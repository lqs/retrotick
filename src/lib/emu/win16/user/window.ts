import { invalidate } from '../../update-area';
import { destroyWindow16 } from './destroy-window';
import { WS_CAPTION, WS_CHILD, WS_POPUP, WS_SYSMENU } from '../../win32/types';
import type { Emulator, Win16Module } from '../../emulator';
import type { WindowInfo } from '../../win32/user32/types';
import { getClientSize, getNonClientMetrics } from '../../win32/user32/_helpers';
import type { Win16UserHelpers } from './index';
import { loadMenu16 } from './shared-user';
import { promoteShownWindow, refreshSecondaryWindow } from '../../win32/user32/top-level';
import { registerPlacement } from './placement';
import { programWndProc, systemClassOfProc } from './system-classes';


// Win16 USER module — Window creation & properties
// Ordinal mappings from Wine's user.exe16.spec

// Fix CCS control (toolbar/statusbar) position at creation time.
// The x86 COMMCTRL.DLL creates these at wrong positions, but
// GetEffectiveClientRect reads them before WM_SIZE fires.
const WS_VISIBLE_BIT = 0x10000000;
function fixCcsPosition(emu: Emulator, hwnd: number, hWndParent: number): void {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd || !hWndParent) return;
  const ucn = wnd.classInfo?.className?.toUpperCase();
  if (ucn !== 'TOOLBARWINDOW' && ucn !== 'MSCTLS_STATUSBAR') return;
  const parent = emu.handles.get<WindowInfo>(hWndParent);
  if (!parent) return;
  let parentCW: number, parentCH: number;
  if (hWndParent === emu.mainWindow && emu.canvas) {
    parentCW = emu.canvas.width; parentCH = emu.canvas.height;
  } else {
    const cs = getClientSize(parent.style, !!parent.hMenu, parent.width, parent.height, true);
    parentCW = cs.cw; parentCH = cs.ch;
  }
  // Store the offset between original and fixed position.
  // The x86 COMMCTRL code reads position from Win16's internal WND struct
  // (which we don't expose in memory), so it positions children relative to
  // the original (-100,-100) coordinates. We'll apply this offset in MoveWindow.
  const origX = wnd.x;
  const origY = wnd.y;
  // CCS controls must be visible and have WS_VISIBLE in style bits
  // (x86 code reads style bits directly to check visibility)
  wnd.visible = true;
  wnd.style |= WS_VISIBLE_BIT;
  if (ucn === 'TOOLBARWINDOW') {
    wnd.x = 0; wnd.y = 0;
    wnd.width = parentCW;
  } else {
    wnd.x = 0; wnd.y = parentCH - wnd.height;
    wnd.width = parentCW;
  }
  // Compute the delta and apply it to existing children.
  // Children created during WM_CREATE were positioned using coordinates based on
  // the original CCS position (e.g. GetWindowRect returning (-100,-100)).
  // Now that we've moved the CCS window, adjust children by the same delta
  // and clamp to y>=0 so nothing extends above the toolbar.
  const dx = wnd.x - origX;
  const dy = wnd.y - origY;
  if (dx !== 0 || dy !== 0) {
    (wnd as any)._ccsChildOffsetY = dy;
    if (wnd.childList) {
      for (const childHwnd of wnd.childList) {
        const child = emu.handles.get<WindowInfo>(childHwnd);
        if (child) {
          child.y = Math.max(0, child.y + dy);
        }
      }
    }
  }
}

// Build a Win16 CREATESTRUCT on the stack and return its linear address.
// Win16 CREATESTRUCT layout (34 bytes):
//   +0:  lpCreateParams (4, far ptr)
//   +4:  hInstance      (2)
//   +6:  hMenu          (2)
//   +8:  hwndParent     (2)
//   +10: cy             (2)
//   +12: cx             (2)
//   +14: y              (2)
//   +16: x              (2)
//   +18: style          (4, LONG)
//   +22: lpszName       (4, far ptr)
//   +26: lpszClass      (4, far ptr)
//   +30: dwExStyle      (4)
function buildCreateStruct16(
  emu: Emulator, lpCreateParams: number, hInstance: number, hMenu: number,
  hWndParent: number, cy: number, cx: number, y: number, x: number,
  style: number, lpszName: number, lpszClass: number, exStyle: number,
): number {
  // Build CREATESTRUCT on the stack (SS == DS in Win16 DGROUP).
  // Don't use allocLocal — it permanently consumes heap space and conflicts
  // with the app's own local heap allocations starting at the heap base.
  // Allocate CREATESTRUCT on the stack by decrementing SP.
  // Don't use allocLocal — it permanently consumes heap space and can
  // overwrite the app's own local heap data at the heap start.
  // SP will be restored by the caller after WM_NCCREATE/WM_CREATE dispatch.
  const sp = emu.cpu.reg[4] & 0xFFFF;
  const dsOffset = (sp - 36) & 0xFFFF; // 34 bytes + 2 alignment
  emu.cpu.reg[4] = (emu.cpu.reg[4] & 0xFFFF0000) | dsOffset;
  const dsBase = emu.cpu.segBase(emu.cpu.ss); // SS == DS in DGROUP
  const addr = dsBase + dsOffset;
  emu.memory.writeU32(addr, lpCreateParams);
  emu.memory.writeU16(addr + 4, hInstance);
  emu.memory.writeU16(addr + 6, hMenu);
  emu.memory.writeU16(addr + 8, hWndParent);
  emu.memory.writeU16(addr + 10, cy & 0xFFFF);
  emu.memory.writeU16(addr + 12, cx & 0xFFFF);
  emu.memory.writeU16(addr + 14, y & 0xFFFF);
  emu.memory.writeU16(addr + 16, x & 0xFFFF);
  emu.memory.writeU32(addr + 18, style);
  emu.memory.writeU32(addr + 22, lpszName);
  emu.memory.writeU32(addr + 26, lpszClass);
  emu.memory.writeU32(addr + 30, exStyle);
  return dsOffset; // Return DS offset (near pointer for 16-bit code)
}

// Send WM_NCCREATE and WM_CREATE to the window's wndProc with a valid CREATESTRUCT.
function sendCreateMessages16(
  emu: Emulator, wndProc: number, hwnd: number, createStructDsOffset: number,
): void {
  const WM_NCCREATE = 0x0081;
  const WM_CREATE = 0x0001;
  // lParam must be a far pointer to the CREATESTRUCT on the stack.
  // Use SS (not DS) because buildCreateStruct16 allocates on SS,
  // and SS != DS when called from DLL code (e.g. COMMCTRL CreateToolbar).
  const lParam = (emu.cpu.ss << 16) | (createStructDsOffset & 0xFFFF);
  emu.callWndProc16(wndProc, hwnd, WM_NCCREATE, 0, lParam);
  emu.callWndProc16(wndProc, hwnd, WM_CREATE, 0, lParam);
}

// Built-in Win16 class atoms (same as Win32)
const BUILTIN_ATOMS: Record<number, string> = {
  0x0080: 'BUTTON',
  0x0081: 'EDIT',
  0x0082: 'STATIC',
  0x0083: 'LISTBOX',
  0x0084: 'SCROLLBAR',
  0x0085: 'COMBOBOX',
  0x0086: 'MDICLIENT',
};

// Resolve a Win16 class name from a raw far-pointer DWORD.
// If HIWORD is 0 and LOWORD is small, it's an atom — resolve to a class name.
export function resolveClassName16(emu: Emulator, rawDWord: number, resolvedPtr: number): string {
  const seg = (rawDWord >>> 16) & 0xFFFF;
  if (seg !== 0) {
    // Real far pointer to a string
    return resolvedPtr ? emu.memory.readCString(resolvedPtr) : '';
  }
  const atom = rawDWord & 0xFFFF;
  if (atom === 0) return '';
  // Check built-in class atoms
  const builtin = BUILTIN_ATOMS[atom];
  if (builtin) return builtin;
  return emu.atomToClassName.get(atom) ?? `ATOM_${atom}`;
}

export function registerWin16UserWindow(emu: Emulator, user: Win16Module, h: Win16UserHelpers): void {
  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 41: CreateWindow — 30 bytes
  // ───────────────────────────────────────────────────────────────────────────
  const createWindow = (dwExStyle: number, extended: boolean): number => {
    const hInstance = emu.readArg16(4);
    const hMenu = emu.readArg16(6);
    const hWndParent = emu.readArg16(8);
    const height = emu.readArg16(10);
    const w = emu.readArg16(12);
    const y = emu.readArg16(14);
    const x = emu.readArg16(16);
    const dwStyle = emu.readArg16DWord(18);
    const lpWindowName = h.readFarPtr(22);
    const lpClassName = h.readFarPtr(26);
    const classNameRaw = emu.readArg16DWord(26);

    const className = resolveClassName16(emu, classNameRaw, lpClassName);
    const windowName = lpWindowName ? emu.memory.readCString(lpWindowName) : '';
    const classInfo = emu.windowClasses.get(className.toUpperCase());
    // Of a child window it is the number of the control
    const menu = dwStyle & WS_CHILD ? 0 : hMenu || loadMenu16(emu, classInfo?.hInstance ?? hInstance, classInfo?.menuName ?? 0);
    // Only child and popup windows can be without a title
    const adjustedStyle = dwStyle & WS_SYSMENU || !(dwStyle & (WS_CHILD | WS_POPUP)) ? dwStyle | WS_CAPTION : dwStyle;
    // Sign-extend 16-bit values for positions (can be negative)
    const sx = (x << 16 >> 16);
    const sy = (y << 16 >> 16);
    const sw = (w << 16 >> 16);
    const sh = (height << 16 >> 16);
    const CW_USEDEFAULT = -0x8000;
    const defW = Math.round(emu.screenWidth * 0.75) || 480;
    const defH = Math.round(emu.screenHeight * 0.75) || 360;
    // MDICLIENT is always visible in practice (container for MDI children)
    const isMDIClient = className.toUpperCase() === 'MDICLIENT';
    const hwnd = emu.handles.alloc('window', {
      win16: true,
      classInfo: classInfo || { className, wndProc: 0, rawWndProc: 0, style: 0, hbrBackground: isMDIClient ? 13 : 0, hIcon: 0, hCursor: 0, cbWndExtra: 0 },
      title: windowName,
      style: adjustedStyle,
      exStyle: dwExStyle,
      x: sx === CW_USEDEFAULT ? 0 : sx,
      y: sy === CW_USEDEFAULT || sx === CW_USEDEFAULT ? 0 : sy,
      width: sw === CW_USEDEFAULT ? defW : (sw < 0 ? 0 : sw),
      height: sh === CW_USEDEFAULT || sw === CW_USEDEFAULT ? defH : (sh < 0 ? 0 : sh),
      hMenu: menu,
      parent: hWndParent,
      wndProc: classInfo?.wndProc || 0,
      rawWndProc: classInfo?.rawWndProc || 0,
      visible: isMDIClient || !!(dwStyle & 0x10000000),
      extraBytes: new Uint8Array(classInfo?.cbWndExtra || 0),
      hInstance,
      children: new Map(),
    });
    { const w = emu.handles.get<WindowInfo>(hwnd); if (w) { w.hwnd = hwnd; if ((dwStyle & 0x10000000) || isMDIClient) { invalidate(w, null, true); } } }

    // Register child in parent's childList (mirrors Win32 create-window.ts)
    if (hWndParent) {
      const parentWnd = emu.handles.get<WindowInfo>(hWndParent);
      if (parentWnd) {
        if (!parentWnd.childList) parentWnd.childList = [];
        const wnd = emu.handles.get<WindowInfo>(hwnd);
        if (wnd) {
          if (dwStyle & WS_CHILD) {
            wnd.controlId = hMenu;
            if (!parentWnd.children) parentWnd.children = new Map();
            parentWnd.children.set(hMenu, hwnd);
          }
        }
        parentWnd.childList.push(hwnd);
      }
    }

    // Promote to mainWindow: skip WS_POPUP and re-promote if a window with
    // WS_CAPTION is created after a bare WS_OVERLAPPED (hidden OLE/DDE windows)
    if (hWndParent === 0 && !(dwStyle & 0x80000000)) { // not WS_POPUP
      const currentMain = emu.mainWindow ? emu.handles.get<WindowInfo>(emu.mainWindow) : null;
      const hasCaption = !!(dwStyle & 0x00C00000); // WS_CAPTION
      const currentHasCaption = currentMain ? !!(currentMain.style & 0x00C00000) : false;
      if (!emu.mainWindow || (!currentHasCaption && hasCaption)) {
        const wnd = emu.handles.get<WindowInfo>(hwnd);
        if (wnd) emu.promoteToMainWindow(hwnd, wnd);
      }
    }

    if (classInfo?.wndProc) {
      // Use resolved dimensions in CREATESTRUCT (Windows resolves CW_USEDEFAULT before WM_CREATE)
      const wndObj = emu.handles.get<WindowInfo>(hwnd);
      const resolvedW = wndObj?.width ?? (sw < 0 ? 0 : sw);
      const resolvedH = wndObj?.height ?? (sh < 0 ? 0 : sh);
      const resolvedX = wndObj?.x ?? (sx < 0 ? 0 : sx);
      const resolvedY = wndObj?.y ?? (sy < 0 ? 0 : sy);
      const savedSP = emu.cpu.reg[4] & 0xFFFF;
      const cs = buildCreateStruct16(emu, emu.readArg16DWord(0), hInstance, hMenu, hWndParent,
        resolvedH, resolvedW, resolvedY, resolvedX, dwStyle, emu.readArg16DWord(22), emu.readArg16DWord(26), dwExStyle);
      if (cs) {
        sendCreateMessages16(emu, classInfo.wndProc, hwnd, cs);
      } else {
        emu.callWndProc16(classInfo.wndProc, hwnd, 0x0001, 0, 0);
      }
      // Send WM_SIZE after WM_CREATE for the main window (apps position children in WM_SIZE)
      if (!extended && hwnd === emu.mainWindow && emu.canvas) {
        const WM_SIZE = 0x0005;
        const cw = emu.canvas.width, ch = emu.canvas.height;
        const lParam = ((ch & 0xFFFF) << 16) | (cw & 0xFFFF);
        emu.callWndProc16(classInfo.wndProc, hwnd, WM_SIZE, 0, lParam);
      }
      emu.cpu.reg[4] = (emu.cpu.reg[4] & 0xFFFF0000) | savedSP;
    }

    // Fix CCS_TOP/CCS_BOTTOM position AFTER WM_CREATE.
    // The x86 code reads position from Win16's internal WND struct (which we don't
    // expose), so it uses the original (-100,-100). We fix the toolbar position AND
    // adjust any children that were positioned relative to the original coordinates.
    fixCcsPosition(emu, hwnd, hWndParent);

    if (!extended && hWndParent === emu.mainWindow && emu.mainWindow && emu.canvas && emu.ne) {
      const cw = emu.canvas.width, ch = emu.canvas.height;
      const lParam = ((ch & 0xFFFF) << 16) | (cw & 0xFFFF);
      emu.postMessage(emu.mainWindow, 0x0005, 0, lParam);
    }

    fixCcsPosition(emu, hwnd, hWndParent);
    return hwnd;
  };
  user.register('CreateWindow', 30, () => createWindow(0, false), 41);
  user.register('CreateWindowEx', 34, () => createWindow(emu.readArg16DWord(30), true), 452);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 42: ShowWindow(hWnd, nCmdShow) — 4 bytes
  // ───────────────────────────────────────────────────────────────────────────
  const showWindow = (hWnd: number, nCmdShow: number): number => {
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    if (!wnd) { console.log(`[WIN16] ShowWindow: wnd not found!`); return 0; }

    const WS_VISIBLE = 0x10000000;
    const wasVisible = wnd.visible;
    wnd.visible = nCmdShow !== 0;
    // Sync WS_VISIBLE style bit so x86 code reading style directly sees correct state
    if (wnd.visible) wnd.style |= WS_VISIBLE;
    else wnd.style &= ~WS_VISIBLE;

    promoteShownWindow(emu, hWnd, wnd);

    // When transitioning from hidden to visible, mark window as needing paint
    if (!wasVisible && wnd.visible) {
      invalidate(wnd, null, true);
    }

    if (wnd.wndProc) {
      const WM_SHOWWINDOW = 0x0018;
      const WM_ACTIVATEAPP = 0x001C;
      const WM_ACTIVATE = 0x0006;
      const WA_ACTIVE = 1;
      emu.callWndProc16(wnd.wndProc, hWnd, WM_SHOWWINDOW, wnd.visible ? 1 : 0, 0);
      if (wnd.visible && hWnd === emu.mainWindow) {
        emu.callWndProc16(wnd.wndProc, hWnd, WM_ACTIVATEAPP, 1, 0);
        emu.callWndProc16(wnd.wndProc, hWnd, WM_ACTIVATE, WA_ACTIVE, 0);
      }

      const { cw, ch } = getClientSize(wnd.style, !!wnd.hMenu, wnd.width, wnd.height, true);
      const WM_SIZE = 0x0005;
      const lParam = ((ch & 0xFFFF) << 16) | (cw & 0xFFFF);
      // Send WM_SIZE synchronously (like real Windows SendMessage) so the
      // window proc can resize children before initialization continues
      emu.callWndProc16(wnd.wndProc, hWnd, WM_SIZE, 0, lParam);
    }
    // Notify control overlays so child controls (EDIT, BUTTON, etc.) get DOM elements
    if (hWnd === emu.mainWindow) {
      if (wasVisible !== wnd.visible) emu.onWindowChange?.(wnd);
      emu.notifyControlOverlays();
    } else if (!(wnd.style & WS_CHILD)) emu.notifyControlOverlays();
    return wasVisible ? 1 : 0;
  };
  user.register('ShowWindow', 4, () => { const [hWnd, nCmdShow] = emu.readPascalArgs16([2, 2]); return showWindow(hWnd, nCmdShow); }, 42);

  // Ordinal 43: CloseWindow(hWnd) — 2 bytes (minimizes the window)
  user.register('CloseWindow', 2, () => {
    const [hWnd] = emu.readPascalArgs16([2]);
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    if (wnd) wnd.minimized = true;
    return 0;
  }, 43);

  // Ordinal 44: OpenIcon(hWnd) — 2 bytes
  user.register('OpenIcon', 2, () => 1, 44);



  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 47: IsWindow(hWnd) — 2 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('IsWindow', 2, () => {
    const hWnd = emu.readArg16(0);
    return emu.handles.getType(hWnd) === 'window' ? 1 : 0;
  }, 47);


  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 49: IsWindowVisible(hWnd) — 2 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('IsWindowVisible', 2, () => {
    const hWnd = emu.readArg16(0);
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    return wnd?.visible ? 1 : 0;
  }, 49);

  // Ordinal 50: FindWindow(lpClassName:4, lpWindowName:4) — 8 bytes
  const otherWindows = new Map<string, number>(); // handles that stand for windows of other programs
  user.register('FindWindow', 8, () => {
    const [classPtr, titlePtr] = emu.readPascalArgs16([4, 4]);
    const text = (ptr: number) => (ptr ? emu.memory.readCString(emu.resolveFarPtr(ptr)).toUpperCase() : null);
    const className = classPtr >>> 16 ? text(classPtr) : classPtr ? (emu.atomToClassName.get(classPtr) ?? '').toUpperCase() : null;
    const title = text(titlePtr);
    const matches = (wnd: WindowInfo) => (className === null || wnd.classInfo?.className.toUpperCase() === className)
      && (title === null || (wnd.title ?? '').toUpperCase() === title);
    const own = emu.handles.findByType<WindowInfo>('window').find(([, wnd]) => !(wnd.style & WS_CHILD) && matches(wnd));
    if (own) return own[0];
    const other = emu.processRegistry?.findWindow(emu, matches);
    if (!other) return 0;
    const key = `${other.emu.pid}:${other.hwnd}`;
    if (!otherWindows.has(key)) otherWindows.set(key, emu.handles.alloc('window of another program', null));
    return otherWindows.get(key)!;
  }, 50);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 53: DestroyWindow(hWnd) — 2 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('DestroyWindow', 2, () => {
    destroyWindow16(emu, emu.readArg16(0));
    return 1;
  }, 53);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 56: MoveWindow(hWnd, x, y, w, h, bRepaint) — 12 bytes
  // ───────────────────────────────────────────────────────────────────────────
  const moveWindow = (hWnd: number, x: number, y: number, w: number, height: number, bRepaint: number): number => {
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    if (wnd) {
      let mx = (x << 16 >> 16), my = (y << 16 >> 16);
      // Sign-extend and clamp dimensions (Win16 uses signed int for width/height)
      const sw = (w << 16 >> 16); const sh = (height << 16 >> 16);
      const mw = sw < 0 ? 0 : sw; const mh = sh < 0 ? 0 : sh;
      // If parent is a CCS control, adjust Y coordinate only: the x86 COMMCTRL code
      // computes Y positions using GetWindowRect which returns screen coords based on
      // the old CCS position (-100,-100). X is already parent-client-relative.
      if (wnd.parent) {
        const parentWnd = emu.handles.get<WindowInfo>(wnd.parent);
        if (parentWnd) {
          const oy = (parentWnd as any)._ccsChildOffsetY;
          if (oy !== undefined) {
            my = my + oy;
            my = Math.max(0, my);
          }
        }
      }
      wnd.x = mx; wnd.y = my;
      const sizeChanged = wnd.width !== mw || wnd.height !== mh;
      wnd.width = mw; wnd.height = mh;
      if (sizeChanged) {
        const { cw, ch } = getClientSize(wnd.style, wnd.hMenu !== 0, mw, mh, true);
        if (hWnd === emu.mainWindow) {
          emu.setupCanvasSize(cw, ch);
          emu.onWindowChange?.(wnd);
        }
        const WM_SIZE = 0x0005;
        const lParam = ((ch & 0xFFFF) << 16) | (cw & 0xFFFF);
        if (wnd.wndProc) {
          const nest = wnd._wmSizeNest || 0;
          if (nest < 2) {
            wnd._wmSizeNest = nest + 1;
            emu.callWndProc16(wnd.wndProc, hWnd, WM_SIZE, 0, lParam);
            wnd._wmSizeNest = nest;
          }
        }
        // MDICLIENT: resize maximized MDI children to fill new area
        if (wnd.classInfo?.className?.toUpperCase() === 'MDICLIENT' && wnd.childList) {
          for (const childHwnd of wnd.childList) {
            const child = emu.handles.get<WindowInfo>(childHwnd);
            if (child && child.maximized) {
              child.x = 0; child.y = 0;
              child.width = cw; child.height = ch;
              invalidate(child, null, true);
              const { cw: ccw, ch: cch } = getClientSize(child.style, !!child.hMenu, cw, ch, true);
              emu.postMessage(childHwnd, WM_SIZE, 2, ((cch & 0xFFFF) << 16) | (ccw & 0xFFFF));
            }
          }
        }
      }
      if (bRepaint) {
        invalidate(wnd, null, true);
      }
      emu.notifyControlOverlays();
    }
    return 1;
  };
  user.register('MoveWindow', 12, () => { const [hWnd, x, y, w, height, bRepaint] = emu.readPascalArgs16([2, 2, 2, 2, 2, 2]); return moveWindow(hWnd, x, y, w, height, bRepaint); }, 56);
  registerPlacement(emu, user, { move: moveWindow, show: showWindow });

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 57: RegisterClass(lpWndClass_ptr) — 4 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('RegisterClass', 4, () => {
    const lpWndClass = h.readFarPtr(0);
    if (lpWndClass) {
      const style = emu.memory.readU16(lpWndClass);
      const rawWndProc = programWndProc(emu.memory.readU32(lpWndClass + 2));
      const wndProc = h.resolveFarPtr(rawWndProc);
      const cbClsExtra = emu.memory.readU16(lpWndClass + 6);
      const cbWndExtra = emu.memory.readU16(lpWndClass + 8);
      const hInstance = emu.memory.readU16(lpWndClass + 10);
      const hIcon = emu.memory.readU16(lpWndClass + 12);
      const hCursor = emu.memory.readU16(lpWndClass + 14);
      const hbrBackground = emu.memory.readU16(lpWndClass + 16);
      const lpszMenuName = emu.memory.readU32(lpWndClass + 18);
      const lpszClassName = h.resolveFarPtr(emu.memory.readU32(lpWndClass + 22));

      const className = lpszClassName ? emu.memory.readCString(lpszClassName) : 'UNKNOWN';
      // console.log(`[WIN16] RegisterClass "${className}" wndProc=0x${wndProc.toString(16)} hInstance=0x${hInstance.toString(16)} DS=0x${emu.cpu.ds.toString(16)}`);

      // A class described with what GetClassInfo told about another one passes its messages on to that
      const described = h.describedClasses.get(lpWndClass);
      h.describedClasses.delete(lpWndClass); // on the stack another class may be described at the same address
      const atom = emu.nextClassAtom++;
      emu.atomToClassName.set(atom, className);
      emu.windowClasses.set(className.toUpperCase(), {
        className,
        baseClassName: systemClassOfProc(emu.memory.readU32(lpWndClass + 2)) ?? described,
        wndProc,
        rawWndProc,
        style,
        cbClsExtra,
        cbWndExtra,
        hInstance,
        hbrBackground,
        hIcon,
        hCursor,
        menuName: lpszMenuName,
      });
      return atom;
    }
    return 0;
  }, 57);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 58: GetClassName(hWnd, lpClassName, nMaxCount) — 8 bytes (2+4+2)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('GetClassName', 8, () => {
    const [hWnd, lpClassName, nMaxCount] = emu.readPascalArgs16([2, 4, 2]);
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    const name = wnd?.classInfo?.className || '';
    return emu.memory.writeAnsi(lpClassName, name, nMaxCount);
  }, 58);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 59: SetActiveWindow(hWnd) — 2 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('SetActiveWindow', 2, () => emu.readArg16(0), 59);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 232: SetWindowPos(hWnd, hWndInsertAfter, x, y, cx, cy, uFlags) — 14 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('SetWindowPos', 14, () => {
    const [hWnd, _hInsertAfter, x, y, cx, cy, uFlags] = emu.readPascalArgs16([2, 2, 2, 2, 2, 2, 2]);
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    if (!wnd) return 0;
    const SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2;
    const SWP_SHOWWINDOW = 0x40, SWP_HIDEWINDOW = 0x80;
    let sizeChanged = false;

    if (!(uFlags & SWP_NOMOVE)) {
      let mx = (x << 16 >> 16), my = (y << 16 >> 16);
      if (wnd.parent) {
        const parentWnd = emu.handles.get<WindowInfo>(wnd.parent);
        if (parentWnd) {
          const oy = (parentWnd as any)._ccsChildOffsetY;
          if (oy !== undefined) {
            my = my + oy;
            my = Math.max(0, my);
          }
        }
      }
      wnd.x = mx; wnd.y = my;
    }
    if (!(uFlags & SWP_NOSIZE)) {
      if (wnd.width !== cx || wnd.height !== cy) sizeChanged = true;
      // Track the toolbar's "internal" height — the x86 COMMCTRL code computes
      // button positions based on this height, but the frame may force a smaller
      // size. Store the max height the x86 code requests so we can compute the
      // DC Y offset needed to center the painted buttons correctly.
      const cn2 = wnd.classInfo?.className?.toUpperCase() || '';
      if (cn2 === 'TOOLBARWINDOW' && cy > (wnd.height || 0)) {
        wnd.internalHeight = cy;
      }
      wnd.width = cx; wnd.height = cy;
    }
    const WS_VIS = 0x10000000;
    if (uFlags & SWP_SHOWWINDOW) { wnd.visible = true; wnd.style |= WS_VIS; promoteShownWindow(emu, hWnd, wnd); }
    if (uFlags & SWP_HIDEWINDOW) { wnd.visible = false; wnd.style &= ~WS_VIS; }

    if (sizeChanged) {
      const { cw, ch } = getClientSize(wnd.style, wnd.hMenu !== 0, wnd.width, wnd.height, true);
      if (hWnd === emu.mainWindow) {
        emu.setupCanvasSize(cw, ch);
        emu.onWindowChange?.(wnd);
      }
      const WM_SIZE = 0x0005;
      if (wnd.wndProc) {
        const lp = ((ch & 0xFFFF) << 16) | (cw & 0xFFFF);
        const nest = wnd._wmSizeNest || 0;
        if (nest < 2) {
          wnd._wmSizeNest = nest + 1;
          emu.callWndProc16(wnd.wndProc, hWnd, WM_SIZE, 0, lp);
          wnd._wmSizeNest = nest;
        }
      }
      // MDICLIENT: resize maximized MDI children to fill new area
      if (wnd.classInfo?.className?.toUpperCase() === 'MDICLIENT' && wnd.childList) {
        for (const childHwnd of wnd.childList) {
          const child = emu.handles.get<WindowInfo>(childHwnd);
          if (child && child.maximized) {
            child.x = 0; child.y = 0;
            child.width = cw; child.height = ch;
            invalidate(child, null, true);
            const { cw: ccw, ch: cch } = getClientSize(child.style, !!child.hMenu, cw, ch, true);
            emu.postMessage(childHwnd, WM_SIZE, 2, ((cch & 0xFFFF) << 16) | (ccw & 0xFFFF));
          }
        }
      }
    }
    emu.notifyControlOverlays();
    return 1;
  }, 232);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 258: MapWindowPoints(hWndFrom, hWndTo, lpPoints, cPoints) — 10 bytes (2+2+4+2)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('MapWindowPoints', 10, () => {
    const [hWndFrom, hWndTo, lpPoints, cPoints] = emu.readPascalArgs16([2, 2, 4, 2]);
    if (!lpPoints || cPoints === 0) return 0;
    const from = h.clientOrigin(hWndFrom);
    const to = h.clientOrigin(hWndTo);
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    for (let i = 0; i < cPoints; i++) {
      const addr = lpPoints + i * 4; // Win16 POINT = 2 x I16 = 4 bytes
      const px = emu.memory.readI16(addr);
      const py = emu.memory.readI16(addr + 2);
      emu.memory.writeU16(addr, (px + dx) & 0xFFFF);
      emu.memory.writeU16(addr + 2, (py + dy) & 0xFFFF);
    }
    return ((dx & 0xFFFF) | ((dy & 0xFFFF) << 16)) >>> 0;
  }, 258);

  // Ordinal 259: BeginDeferWindowPos(nNumWindows) → HDWP
  user.register('BeginDeferWindowPos', 2, () => {
    emu.readPascalArgs16([2]); // nNumWindows (ignored, just consume)
    return emu.handles.alloc('dwp', { entries: [] as { hWnd: number; x: number; y: number; cx: number; cy: number; uFlags: number }[] });
  }, 259);

  // Ordinal 260: DeferWindowPos(hWinPosInfo, hWnd, hWndInsertAfter, x, y, cx, cy, uFlags) — 16 bytes
  user.register('DeferWindowPos', 16, () => {
    const [hWinPosInfo, hWnd, _hInsert, x, y, cx, cy, uFlags] = emu.readPascalArgs16([2, 2, 2, 2, 2, 2, 2, 2]);
    const dwp = emu.handles.get<{ entries: { hWnd: number; x: number; y: number; cx: number; cy: number; uFlags: number }[] }>(hWinPosInfo);
    if (dwp && dwp.entries) {
      dwp.entries.push({ hWnd, x: (x << 16 >> 16), y: (y << 16 >> 16), cx, cy, uFlags });
    }
    return hWinPosInfo;
  }, 260);

  // Ordinal 261: EndDeferWindowPos(hWinPosInfo) — 2 bytes
  user.register('EndDeferWindowPos', 2, () => {
    const [hWinPosInfo] = emu.readPascalArgs16([2]);
    const SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_SHOWWINDOW = 0x40, SWP_HIDEWINDOW = 0x80;
    const dwp = emu.handles.get<{ entries: { hWnd: number; x: number; y: number; cx: number; cy: number; uFlags: number }[] }>(hWinPosInfo);
    if (dwp && dwp.entries) {
      for (const e of dwp.entries) {
        const wnd = emu.handles.get<WindowInfo>(e.hWnd);
        if (!wnd) continue;
        if (!(e.uFlags & SWP_NOMOVE)) { wnd.x = e.x; wnd.y = e.y; }
        if (!(e.uFlags & SWP_NOSIZE)) { wnd.width = e.cx; wnd.height = e.cy; }
        if (e.uFlags & SWP_SHOWWINDOW) { wnd.visible = true; wnd.style |= 0x10000000; }
        if (e.uFlags & SWP_HIDEWINDOW) { wnd.visible = false; wnd.style &= ~0x10000000; }
        invalidate(wnd);
      }
      emu.handles.free(hWinPosInfo);
    }
    emu.notifyControlOverlays();
    return 1;
  }, 261);

  // Ordinal 262: GetWindow(hWnd, uCmd) — 4 bytes
  user.register('GetWindow', 4, () => {
    const [hWnd, uCmd] = emu.readPascalArgs16([2, 2]);
    const GW_HWNDFIRST = 0, GW_HWNDLAST = 1, GW_HWNDNEXT = 2, GW_HWNDPREV = 3, GW_OWNER = 4, GW_CHILD = 5;
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    if (!wnd) return 0;
    if (uCmd === GW_CHILD) {
      return wnd.childList?.[0] ?? 0;
    }
    if (uCmd === GW_OWNER) {
      return (wnd as any).owner || 0;
    }
    // For sibling navigation, find in parent's childList
    if (wnd.parent) {
      const parentWnd = emu.handles.get<WindowInfo>(wnd.parent);
      const siblings = parentWnd?.childList;
      if (siblings) {
        const idx = siblings.indexOf(hWnd);
        if (uCmd === GW_HWNDNEXT) return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1] : 0;
        if (uCmd === GW_HWNDPREV) return idx > 0 ? siblings[idx - 1] : 0;
        if (uCmd === GW_HWNDFIRST) return siblings[0] ?? 0;
        if (uCmd === GW_HWNDLAST) return siblings[siblings.length - 1] ?? 0;
      }
    }
    return 0;
  }, 262);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 266: SetMessageQueue(cMsg) — 2 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('SetMessageQueue', 2, () => 1, 266);
}
