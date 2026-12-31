import { invalidate } from '../../update-area';
import type { Emulator } from '../../emulator';
import type { WindowInfo } from '../../win32/user32/types';
import { getClientSize } from '../../win32/user32/_helpers';

// Win16 USER module — messages of MDI client windows

const WM_MDICREATE = 0x0220;
const WM_MDIGETACTIVE = 0x0229;

/** undefined: the message is none of an MDI client */
export function handleMdiClientMessage16(emu: Emulator, hWnd: number, wnd: WindowInfo, message: number, wParam: number, lParam: number): number | undefined {
  if (message === WM_MDICREATE) {
    // lParam is a far pointer to MDICREATESTRUCT (Win16):
    //   szClass   (4) far ptr to class name
    //   szTitle   (4) far ptr to title
    //   hOwner    (2) instance handle
    //   x         (2)
    //   y         (2)
    //   cx        (2)
    //   cy        (2)
    //   style     (4) window style
    //   lParam    (4) app-defined
    const mdiAddr = emu.resolveFarPtr(lParam);
    const szClassPtr = emu.memory.readU32(mdiAddr);
    const szTitlePtr = emu.memory.readU32(mdiAddr + 4);
    const hOwner = emu.memory.readU16(mdiAddr + 8);
    const mdiX = emu.memory.readU16(mdiAddr + 10);
    const mdiY = emu.memory.readU16(mdiAddr + 12);
    const mdiCX = emu.memory.readU16(mdiAddr + 14);
    const mdiCY = emu.memory.readU16(mdiAddr + 16);
    const mdiStyle = emu.memory.readU32(mdiAddr + 18);
    const mdiLParam = emu.memory.readU32(mdiAddr + 22);

    const classAddr = emu.resolveFarPtr(szClassPtr);
    const titleAddr = emu.resolveFarPtr(szTitlePtr);
    const mdiClassName = classAddr ? emu.memory.readCString(classAddr) : '';
    const mdiTitle = titleAddr ? emu.memory.readCString(titleAddr) : '';

    const classInfo = emu.windowClasses.get(mdiClassName.toUpperCase());
    // Sign-extend 16-bit coordinates (same as MoveWindow/SetWindowPos)
    const CW_USEDEFAULT = -32768; // 0x8000 sign-extended
    const mdiXs = (mdiX << 16) >> 16;
    const mdiYs = (mdiY << 16) >> 16;
    const mdiCXs = (mdiCX << 16) >> 16;
    const mdiCYs = (mdiCY << 16) >> 16;
    console.log(`[WIN16] WM_MDICREATE class="${mdiClassName}" title="${mdiTitle}" ${mdiCXs}x${mdiCYs} style=0x${mdiStyle.toString(16)} wndProc=0x${(classInfo?.wndProc||0).toString(16)} cbExtra=${classInfo?.cbWndExtra||0} lParam=0x${mdiLParam.toString(16)}`);

    const WS_CHILD = 0x40000000;
    const WS_VISIBLE = 0x10000000;
    const WS_CLIPSIBLINGS = 0x04000000;
    // MDI children implicitly get caption/frame styles (Windows 3.1 default)
    const WS_CAPTION = 0x00C00000;
    const WS_SYSMENU = 0x00080000;
    const WS_THICKFRAME = 0x00040000;
    const WS_MINIMIZEBOX = 0x00020000;
    const WS_MAXIMIZEBOX = 0x00010000;
    const mdiDefaultStyle = WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;
    const childStyle = mdiStyle | WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | mdiDefaultStyle;

    // Auto-size to MDIClient's CLIENT area (not window area — MDICLIENT has WS_BORDER)
    const { cw: mdiCW, ch: mdiCH } = getClientSize(wnd.style, false, wnd.width, wnd.height, true);
    const clientW = mdiCW || (emu.canvas?.width ?? 320);
    const clientH = mdiCH || (emu.canvas?.height ?? 200);
    // Resolve position and size: CW_USEDEFAULT or negative → fill MDICLIENT area;
    // if requested size exceeds client area, fill it entirely (Windows 3.1 behavior)
    let childX = (mdiXs === CW_USEDEFAULT || mdiXs < 0) ? 0 : mdiXs;
    let childY = (mdiYs === CW_USEDEFAULT || mdiYs < 0) ? 0 : mdiYs;
    let childW = (mdiCXs === CW_USEDEFAULT || mdiCXs <= 0) ? clientW : mdiCXs;
    let childH = (mdiCYs === CW_USEDEFAULT || mdiCYs <= 0) ? clientH : mdiCYs;
    if (childW > clientW || childH > clientH) {
      childX = 0; childY = 0; childW = clientW; childH = clientH;
    }
    const childHwnd = emu.handles.alloc('window', {
      win16: true,
      classInfo: classInfo || { className: mdiClassName, wndProc: 0, rawWndProc: 0, style: 0, hbrBackground: 0, hIcon: 0, hCursor: 0, cbWndExtra: 0 },
      title: mdiTitle,
      style: childStyle,
      exStyle: 0,
      x: childX,
      y: childY,
      width: childW,
      height: childH,
      hMenu: 0,
      parent: hWnd,
      wndProc: classInfo?.wndProc || 0,
      rawWndProc: classInfo?.rawWndProc || 0,
      visible: true,
      extraBytes: new Uint8Array(classInfo?.cbWndExtra || 0),
      children: new Map(),
    });
    { const w = emu.handles.get<WindowInfo>(childHwnd); if (w) { w.hwnd = childHwnd; invalidate(w, null, true); } }

    // Register child in parent's childList
    if (!wnd.childList) wnd.childList = [];
    wnd.childList.push(childHwnd);

    // Track active MDI child on the MDIClient; remember the old one
    const prevActiveChild = (wnd as any).mdiActiveChild || 0;
    (wnd as any).mdiActiveChild = childHwnd;

    // Send WM_CREATE to child if it has a wndProc
    if (classInfo?.wndProc) {
      const savedSP = emu.cpu.reg[4] & 0xFFFF;
      // Build CREATESTRUCT on the stack (SS == DS in Win16 DGROUP).
      // Must NOT use allocHeap — heap addresses are outside the DS segment,
      // so converting to DS:offset far pointer would give a bogus pointer.
      // CREATESTRUCT16: lpCreateParams(4), hInstance(2), hMenu(2), hWndParent(2),
      //   cy(2), cx(2), y(2), x(2), style(4), lpszName(4), lpszClass(4), dwExStyle(4)
      const sp = emu.cpu.reg[4] & 0xFFFF;
      const csOffset = (sp - 36) & 0xFFFF; // 34 bytes + 2 alignment
      emu.cpu.reg[4] = (emu.cpu.reg[4] & 0xFFFF0000) | csOffset;
      const dsBase = emu.cpu.segBase(emu.cpu.ss); // SS == DS in DGROUP
      const csAddr = dsBase + csOffset;
      emu.memory.writeU32(csAddr + 0, mdiLParam);     // lpCreateParams = MDICREATESTRUCT.lParam
      emu.memory.writeU16(csAddr + 4, hOwner);         // hInstance
      emu.memory.writeU16(csAddr + 6, 0);              // hMenu
      emu.memory.writeU16(csAddr + 8, hWnd);           // hWndParent (MDIClient)
      const childWnd = emu.handles.get<WindowInfo>(childHwnd)!;
      emu.memory.writeU16(csAddr + 10, childWnd.height & 0xFFFF); // cy
      emu.memory.writeU16(csAddr + 12, childWnd.width & 0xFFFF);  // cx
      emu.memory.writeU16(csAddr + 14, childWnd.y & 0xFFFF);      // y
      emu.memory.writeU16(csAddr + 16, childWnd.x & 0xFFFF);      // x
      emu.memory.writeU32(csAddr + 18, childStyle);    // style
      emu.memory.writeU32(csAddr + 22, szTitlePtr);    // lpszName
      emu.memory.writeU32(csAddr + 26, szClassPtr);    // lpszClass
      emu.memory.writeU32(csAddr + 30, 0);             // dwExStyle
      // Far pointer: DS:offset (SS == DS in DGROUP)
      const csFarPtr = ((emu.cpu.ds & 0xFFFF) << 16) | (csOffset & 0xFFFF);
      const WM_NCCREATE = 0x0081;
      const WM_CREATE = 0x0001;
      emu.callWndProc16(classInfo.wndProc, childHwnd, WM_NCCREATE, 0, csFarPtr);
      emu.callWndProc16(classInfo.wndProc, childHwnd, WM_CREATE, 0, csFarPtr);
      emu.cpu.reg[4] = (emu.cpu.reg[4] & 0xFFFF0000) | savedSP;

      // Send WM_SIZE with client area dimensions
      const WM_SIZE = 0x0005;
      const { cw: sizeW, ch: sizeH } = getClientSize(childWnd.style, false, childWnd.width, childWnd.height, true);
      const sizeLParam = ((sizeH & 0xFFFF) << 16) | (sizeW & 0xFFFF);
      emu.callWndProc16(classInfo.wndProc, childHwnd, WM_SIZE, 0, sizeLParam);
      emu.cpu.reg[4] = (emu.cpu.reg[4] & 0xFFFF0000) | savedSP;
    }

    // Send WM_MDIACTIVATE to old and new children (Win16 format):
    //   wParam = TRUE if activating, FALSE if deactivating
    //   lParam = MAKELONG(hwndActivating, hwndDeactivating)
    const WM_MDIACTIVATE_MSG = 0x0222;
    const activateLParam = ((prevActiveChild & 0xFFFF) << 16) | (childHwnd & 0xFFFF);
    if (prevActiveChild) {
      const prevWnd = emu.handles.get<WindowInfo>(prevActiveChild);
      if (prevWnd?.wndProc) {
        emu.callWndProc16(prevWnd.wndProc, prevActiveChild, WM_MDIACTIVATE_MSG, 0, activateLParam);
      }
    }
    {
      const newWnd = emu.handles.get<WindowInfo>(childHwnd);
      if (newWnd?.wndProc) {
        emu.callWndProc16(newWnd.wndProc, childHwnd, WM_MDIACTIVATE_MSG, 1, activateLParam);
      }
    }

    // Invalidate mainWindow so next WM_PAINT cycle picks up the new MDI child
    const mainWnd = emu.handles.get<WindowInfo>(emu.mainWindow);
    if (mainWnd) { invalidate(mainWnd); }

    console.log(`[WIN16] WM_MDICREATE → created hwnd=0x${childHwnd.toString(16)}`);
    return childHwnd;
  }
  if (message === WM_MDIGETACTIVE) {
    return (wnd as any).mdiActiveChild || 0;
  }
  const WM_MDIACTIVATE = 0x0222;
  const WM_MDIDESTROY = 0x0221;
  const WM_MDITILE = 0x0226;
  const WM_MDICASCADE = 0x0227;
  const WM_MDIICONARRANGE = 0x0228;
  const WM_MDISETMENU = 0x0230;
  if (message === WM_MDIACTIVATE) {
    const prevActive = (wnd as any).mdiActiveChild || 0;
    const newActive = wParam & 0xFFFF;
    (wnd as any).mdiActiveChild = newActive;
    // Move to end of childList for z-ordering (top = last)
    if (wnd.childList) {
      const idx = wnd.childList.indexOf(newActive);
      if (idx >= 0) {
        wnd.childList.splice(idx, 1);
        wnd.childList.push(newActive);
      }
    }
    // Forward WM_MDIACTIVATE to old and new children (Win16 format)
    const actLParam = ((prevActive & 0xFFFF) << 16) | (newActive & 0xFFFF);
    if (prevActive && prevActive !== newActive) {
      const prevWnd = emu.handles.get<WindowInfo>(prevActive);
      if (prevWnd?.wndProc) {
        emu.callWndProc16(prevWnd.wndProc, prevActive, WM_MDIACTIVATE, 0, actLParam);
      }
    }
    if (newActive) {
      const newWnd = emu.handles.get<WindowInfo>(newActive);
      if (newWnd?.wndProc) {
        emu.callWndProc16(newWnd.wndProc, newActive, WM_MDIACTIVATE, 1, actLParam);
      }
    }
    const mainWnd = emu.handles.get<WindowInfo>(emu.mainWindow);
    if (mainWnd) invalidate(mainWnd);
    emu.notifyControlOverlays();
    return 0;
  }
  if (message === WM_MDIDESTROY) {
    // Destroy the MDI child window
    const childToDestroy = wParam;
    if (wnd.childList) {
      const idx = wnd.childList.indexOf(childToDestroy);
      if (idx >= 0) wnd.childList.splice(idx, 1);
    }
    const mainWnd = emu.handles.get<WindowInfo>(emu.mainWindow);
    if (mainWnd) invalidate(mainWnd);
    return 0;
  }
  if (message === WM_MDITILE) {
    // Tile MDI children horizontally or vertically
    if (wnd.childList && wnd.childList.length > 0) {
      const visibleChildren = wnd.childList.filter(h => {
        const c = emu.handles.get<WindowInfo>(h);
        return c && c.visible;
      });
      const count = visibleChildren.length;
      if (count > 0) {
        const areaW = wnd.width || (emu.canvas?.width ?? 640);
        const areaH = wnd.height || (emu.canvas?.height ?? 480);
        const MDITILE_VERTICAL = 0x0000;
        const isVertical = (wParam & 0x0001) === MDITILE_VERTICAL;
        const cols = isVertical ? Math.ceil(Math.sqrt(count)) : 1;
        const rows = Math.ceil(count / cols);
        const tileW = Math.floor(areaW / cols);
        const tileH = Math.floor(areaH / rows);
        for (let i = 0; i < count; i++) {
          const child = emu.handles.get<WindowInfo>(visibleChildren[i]);
          if (!child) continue;
          const col = i % cols;
          const row = Math.floor(i / cols);
          child.x = col * tileW;
          child.y = row * tileH;
          child.width = tileW;
          child.height = tileH;
          invalidate(child);
          if (child.wndProc) {
            const { cw: tw, ch: th } = getClientSize(child.style, false, child.width, child.height, true);
            const lp = ((th & 0xFFFF) << 16) | (tw & 0xFFFF);
            emu.callWndProc16(child.wndProc, visibleChildren[i], 0x0005, 0, lp); // WM_SIZE
          }
        }
        const mainWnd = emu.handles.get<WindowInfo>(emu.mainWindow);
        if (mainWnd) invalidate(mainWnd);
      }
    }
    return 0;
  }
  if (message === WM_MDICASCADE) {
    // Cascade MDI children with offset
    if (wnd.childList && wnd.childList.length > 0) {
      const visibleChildren = wnd.childList.filter(h => {
        const c = emu.handles.get<WindowInfo>(h);
        return c && c.visible;
      });
      const count = visibleChildren.length;
      if (count > 0) {
        const areaW = wnd.width || (emu.canvas?.width ?? 640);
        const areaH = wnd.height || (emu.canvas?.height ?? 480);
        const cascadeOffset = 20;
        const childW = Math.max(100, areaW - cascadeOffset * (count - 1));
        const childH = Math.max(80, areaH - cascadeOffset * (count - 1));
        for (let i = 0; i < count; i++) {
          const child = emu.handles.get<WindowInfo>(visibleChildren[i]);
          if (!child) continue;
          child.x = i * cascadeOffset;
          child.y = i * cascadeOffset;
          child.width = childW;
          child.height = childH;
          invalidate(child);
          if (child.wndProc) {
            const { cw: cw2, ch: ch2 } = getClientSize(child.style, false, child.width, child.height, true);
            const lp = ((ch2 & 0xFFFF) << 16) | (cw2 & 0xFFFF);
            emu.callWndProc16(child.wndProc, visibleChildren[i], 0x0005, 0, lp); // WM_SIZE
          }
        }
        const mainWnd = emu.handles.get<WindowInfo>(emu.mainWindow);
        if (mainWnd) invalidate(mainWnd);
      }
    }
    return 0;
  }
  if (message === WM_MDIICONARRANGE || message === WM_MDISETMENU) {
    return 0;
  }
  return undefined;
}
