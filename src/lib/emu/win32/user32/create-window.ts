import { SC_MAXIMIZE, SC_MINIMIZE, SC_RESTORE } from '../types';
import { activateChild, changeState, isMdiClient, sendTo } from './mdi-client';
import { invalidate, invalidateTree, placeOf, mustPaint, takePaint, uncover } from '../../update-area';
import { childFromPoint, windowFromPoint } from './window-from-point';
import { activateWindow, releaseActivation } from './activation';
import { type Emulator, getNextCascadePos } from '../../emulator';
import { restack, SWP_NOZORDER } from './stacking';
import { destroyWindowThen } from './destroy-window';
import type { WindowInfo, WndClassInfo } from './types';
import { getClientSize, getNonClientMetrics, clampToMinTrackSize } from './_helpers';
import { loadMenu } from './menu-data';
import {
  WM_SHOWWINDOW,
  WM_SIZE, WM_PAINT, WM_DESTROY,
  WS_CHILD, WM_MOVE, WM_NCDESTROY, WM_WINDOWPOSCHANGED,
  CW_USEDEFAULT, WS_POPUP, WM_CANCELMODE, WM_ENABLE, WS_DISABLED,
} from '../types';
import { promoteOwnedWindow, promoteShownWindow, refreshSecondaryWindow } from './top-level';
import { isOwnerDrawButton } from '../../emu-render';
import { prepareCreateStruct, sendCreateMessages } from './create-messages';

/** Extent of windows that leave it to the system: three quarters of the screen */
const defaultSize = (screen: number) => Math.floor((screen * 3) / 4);

interface Place { x: number; y: number; width: number; height: number }

/** CW_USEDEFAULT: the system chooses for overlapped windows; for the others it stands for zero */
function defaultPlace(emu: Emulator, cls: WndClassInfo, style: number, { x, y, width, height }: Place): Place {
  const isDefault = (value: number) => (value | 0) === (CW_USEDEFAULT | 0);
  if (style & (WS_CHILD | WS_POPUP)) {
    const orZero = (value: number) => (isDefault(value) ? 0 : value);
    return { x: orZero(x), y: orZero(y), width: orZero(width), height: orZero(height) };
  }
  const cascade = isDefault(x), chosen = (size: number) => isDefault(size) || (cascade && size === 0);
  const place = cascade && cls.wndProc ? getNextCascadePos(emu.screenWidth, emu.screenHeight) : { x: cascade ? 0 : x, y: 0 };
  return {
    x: place.x, y: isDefault(y) ? place.y : y,
    width: chosen(width) ? defaultSize(emu.screenWidth) : width, height: chosen(height) ? defaultSize(emu.screenHeight) : height,
  };
}

export function registerCreateWindow(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');
  const windowClasses = emu.windowClasses;
  const atomToClassName = emu.atomToClassName;

  // Resolve className from either a string pointer or an ATOM
  function resolveClassName(classNamePtr: number): string {
    if (classNamePtr < 0x10000) {
      // It's an ATOM, look up the class name
      return atomToClassName.get(classNamePtr) || `#${classNamePtr}`;
    }
    return emu.memory.readCString(classNamePtr);
  }

  function resolveClassNameW(classNamePtr: number): string {
    if (classNamePtr < 0x10000) {
      return atomToClassName.get(classNamePtr) || `#${classNamePtr}`;
    }
    return emu.memory.readUTF16String(classNamePtr);
  }

  user32.register('CreateWindowExA', 12, () => {
    const exStyle = emu.readArg(0);
    const classNamePtr = emu.readArg(1);
    const titlePtr = emu.readArg(2);
    const style = emu.readArg(3);
    let x = emu.readArg(4) | 0;
    let y = emu.readArg(5) | 0;
    let width = emu.readArg(6) | 0;
    let height = emu.readArg(7) | 0;
    const hParent = emu.readArg(8);
    const hMenu = emu.readArg(9);
    const hInstance = emu.readArg(10);
    const lpParam = emu.readArg(11);

    const className = resolveClassName(classNamePtr);
    const title = titlePtr ? emu.memory.readCString(titlePtr) : '';

    const cls = windowClasses.get(className) || windowClasses.get(className.toUpperCase());
    if (!cls) {
      console.warn(`Window class not found: ${className} (classNamePtr=0x${classNamePtr.toString(16)}, registered: [${[...windowClasses.keys()].join(', ')}])`);
      return 0;
    }

    ({ x, y, width, height } = defaultPlace(emu, cls, style, { x, y, width, height }));

    const wnd: WindowInfo = {
      hwnd: 0,
      classInfo: cls,
      wndProc: cls.wndProc,
      parent: hParent,
      x, y, width, height,
      style, exStyle,
      title,
      visible: !!(style & 0x10000000), // WS_VISIBLE
      hMenu,
      extraBytes: new Uint8Array(Math.max(0, cls.cbWndExtra)),
      userData: 0,
      unicode: cls.unicode,
      ownerThreadId: emu.currentThread?.id,
    };

    // Auto-load menu from class menuName if hMenu=0 for non-child windows
    if (!hMenu && !(style & WS_CHILD) && cls.menuResource) {
      wnd.hMenu = loadMenu(emu, cls.hInstance, cls.menuResource);
    }

    const hwnd = emu.handles.alloc('window', wnd);
    wnd.hwnd = hwnd;

    console.log(`[WND] CreateWindowExA class="${className}" title="${title}" hwnd=0x${hwnd.toString(16)} pos=${x},${y} size=${width}x${height} parent=0x${hParent.toString(16)} style=0x${style.toString(16)}`);

    // Register as child of parent window
    if (hParent && (style & WS_CHILD)) {
      const parentWnd = emu.handles.get<WindowInfo>(hParent);
      if (parentWnd) {
        if (!parentWnd.children) parentWnd.children = new Map();
        if (!parentWnd.childList) parentWnd.childList = [];
        const controlId = hMenu; // for child windows, hMenu is the control ID
        wnd.controlId = controlId;
        parentWnd.children.set(controlId, hwnd);
        parentWnd.childList.push(hwnd);
      }
    }

    // Set as main window for parentless windows with actual size
    if ((!hParent || hParent === 0) && width > 0 && height > 0 && emu.mainWindow === 0) {
      emu.promoteToMainWindow(hwnd, wnd);
    }
    // If current mainWindow is an invisible/zero-size WS_POPUP (e.g. Delphi TApplication),
    // replace it with the first non-popup overlapped window (the actual visible form).
    // Don't replace a visible popup (e.g. splash screen) — wait for ShowWindow instead.
    if (emu.mainWindow !== 0 && !(style & WS_CHILD) && !(style & WS_POPUP) && width > 0 && height > 0) {
      const curMain = emu.handles.get<WindowInfo>(emu.mainWindow);
      if (curMain && (curMain.style & WS_POPUP) && (!curMain.visible || curMain.width === 0 || curMain.height === 0)) {
        console.log(`[WND] Replacing popup mainWindow 0x${emu.mainWindow.toString(16)} with overlapped 0x${hwnd.toString(16)}`);
        emu.promoteToMainWindow(hwnd, wnd);
      }
    }

    const createStruct = prepareCreateStruct(emu, hwnd, wnd, {
      param: lpParam, instance: hInstance, menu: hMenu, title: titlePtr, className: classNamePtr,
    });
    return sendCreateMessages(emu, hwnd, wnd, createStruct);
  });

  // CreateWindowExW
  user32.register('CreateWindowExW', 12, () => {
    const exStyle = emu.readArg(0);
    const classNamePtr = emu.readArg(1);
    const titlePtr = emu.readArg(2);
    const style = emu.readArg(3);
    let x = emu.readArg(4) | 0;
    let y = emu.readArg(5) | 0;
    let width = emu.readArg(6) | 0;
    let height = emu.readArg(7) | 0;
    const hParent = emu.readArg(8);
    const hMenu = emu.readArg(9);
    const hInstance = emu.readArg(10);
    const lpParam = emu.readArg(11);

    const className = classNamePtr < 0x10000
      ? (atomToClassName.get(classNamePtr) || `#${classNamePtr}`)
      : emu.memory.readUTF16String(classNamePtr);
    const title = titlePtr ? emu.memory.readUTF16String(titlePtr) : '';

    const cls = windowClasses.get(className) || windowClasses.get(className.toUpperCase());
    if (!cls) {
      console.warn(`Window class not found: ${className}`);
      return 0;
    }

    ({ x, y, width, height } = defaultPlace(emu, cls, style, { x, y, width, height }));
    // Clamp absurd sizes (e.g. from corrupted registry data)
    const maxDim = Math.max(emu.screenWidth, emu.screenHeight, 1024) * 2;
    if (width > maxDim) width = 320;
    if (height > maxDim) height = 240;

    const WS_CHILD_W = 0x40000000;

    const wnd: WindowInfo = {
      hwnd: 0, classInfo: cls,
      wndProc: cls.wndProc,
      parent: hParent,
      x, y, width, height,
      style, exStyle, title,
      visible: !!(style & 0x10000000), hMenu, // WS_VISIBLE
      extraBytes: new Uint8Array(Math.max(0, cls.cbWndExtra)),
      userData: 0,
      unicode: cls.unicode ?? !cls.hInstance,
      ownerThreadId: emu.currentThread?.id,
    };

    // Auto-load menu from class menuName if hMenu=0 for non-child windows
    if (!hMenu && !(style & WS_CHILD_W) && cls.menuResource) {
      wnd.hMenu = loadMenu(emu, cls.hInstance, cls.menuResource);
    }

    const hwnd = emu.handles.alloc('window', wnd);
    wnd.hwnd = hwnd;

    console.log(`[WND] CreateWindowExW class="${className}" title="${title}" hwnd=0x${hwnd.toString(16)} size=${width}x${height} parent=0x${hParent.toString(16)} style=0x${style.toString(16)}`);

    // Register as child of parent window
    if (hParent && (style & WS_CHILD_W)) {
      const parentWnd = emu.handles.get<WindowInfo>(hParent);
      if (parentWnd) {
        if (!parentWnd.children) parentWnd.children = new Map();
        if (!parentWnd.childList) parentWnd.childList = [];
        const controlId = hMenu;
        wnd.controlId = controlId;
        parentWnd.children.set(controlId, hwnd);
        parentWnd.childList.push(hwnd);
      }
    }

    if ((!hParent || hParent === 0) && width > 0 && height > 0 && emu.mainWindow === 0) {
      emu.promoteToMainWindow(hwnd, wnd);
    }
    if (emu.mainWindow !== 0 && !(style & WS_CHILD) && !(style & WS_POPUP) && width > 0 && height > 0) {
      const curMain = emu.handles.get<WindowInfo>(emu.mainWindow);
      if (curMain && (curMain.style & WS_POPUP) && (!curMain.visible || curMain.width === 0 || curMain.height === 0)) {
        console.log(`[WND] Replacing popup mainWindow 0x${emu.mainWindow.toString(16)} with overlapped 0x${hwnd.toString(16)}`);
        emu.promoteToMainWindow(hwnd, wnd);
      }
    }

    const createStruct = prepareCreateStruct(emu, hwnd, wnd, {
      param: lpParam, instance: hInstance, menu: hMenu, title: titlePtr, className: classNamePtr,
    });
    return sendCreateMessages(emu, hwnd, wnd, createStruct);
  });

  user32.register('DestroyWindow', 1, () => destroyWindowThen(emu, emu.readArg(0), destroyed => (destroyed ? 1 : 0)));

  user32.register('UpdateWindow', 1, () => {
    const hwnd = emu.readArg(0);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!wnd) return 0;

    // Only send WM_PAINT if window needs repainting
    if (mustPaint(emu, wnd)) {
      takePaint(wnd);
      emu.callWndProc(wnd.wndProc, hwnd, WM_PAINT, 0, 0);
    }
    return 1;
  });

  user32.register('BringWindowToTop', 1, () => {
    restack(emu, emu.readArg(0), 0);
    return emu.handles.get(emu.readArg(0)) ? 1 : 0;
  });
  user32.register('IsWindowEnabled', 1, () => {
    const hwnd = emu.readArg(0);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    return wnd ? ((wnd.style & 0x08000000) ? 0 : 1) : 0; // WS_DISABLED
  });
  user32.register('IsIconic', 1, () => {
    const hwnd = emu.readArg(0);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    return (wnd && wnd.minimized) ? 1 : 0;
  });
  user32.register('IsZoomed', 1, () => {
    const hwnd = emu.readArg(0);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    return (wnd && wnd.maximized) ? 1 : 0;
  });
  user32.register('IsChild', 2, () => {
    // IsChild(hwndParent, hwnd) — check if hwnd is a child of hwndParent
    const _hParent = emu.readArg(0);
    const hwnd = emu.readArg(1);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    return (wnd && wnd.parent === _hParent) ? 1 : 0;
  });
  user32.register('GetParent', 1, () => {
    const hwnd = emu.readArg(0);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    // An overlapped window does not tell its owner; GetWindow does
    return wnd && wnd.style & (WS_CHILD | WS_POPUP) ? wnd.parent || 0 : 0;
  });
  user32.register('SetParent', 2, () => {
    const hwndChild = emu.readArg(0);
    const hwndNewParent = emu.readArg(1);
    const child = emu.handles.get<WindowInfo>(hwndChild);
    if (!child) return 0;
    const oldParent = child.parent || 0;
    // Remove from old parent's childList
    if (oldParent) {
      const oldPW = emu.handles.get<WindowInfo>(oldParent);
      if (oldPW?.childList) {
        const idx = oldPW.childList.indexOf(hwndChild);
        if (idx >= 0) oldPW.childList.splice(idx, 1);
      }
    }
    // Add to new parent's childList
    child.parent = hwndNewParent;
    if (hwndNewParent) {
      const newPW = emu.handles.get<WindowInfo>(hwndNewParent);
      if (newPW) {
        if (!newPW.childList) newPW.childList = [];
        newPW.childList.push(hwndChild);
        if (!newPW.children) newPW.children = new Map();
        if (child.controlId !== undefined) newPW.children.set(child.controlId, hwndChild);
      }
    }
    return oldParent;
  });

  user32.register('EnableWindow', 2, () => { // (window, enable) → whether it was disabled
    const hwnd = emu.readArg(0), enable = emu.readArg(1) !== 0, wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!wnd) return 0;
    const wasDisabled = (wnd.style & WS_DISABLED) !== 0;
    if (enable !== wasDisabled) return wasDisabled ? 1 : 0;
    if (enable) wnd.style &= ~WS_DISABLED;
    else {
      sendTo(emu, hwnd, WM_CANCELMODE, 0, 0);
      wnd.style |= WS_DISABLED;
    }
    if (isOwnerDrawButton(wnd)) invalidate(wnd); // its parent draws it differently now
    emu.notifyControlOverlays();
    sendTo(emu, hwnd, WM_ENABLE, enable ? 1 : 0, 0);
    return wasDisabled ? 1 : 0;
  });
  user32.register('WindowFromPoint', 2, () => windowFromPoint(emu, emu.readArg(0) | 0, emu.readArg(1) | 0));
  const childAt = (skip: () => number) => () => childFromPoint(emu, emu.readArg(0), emu.readArg(1) | 0, emu.readArg(2) | 0, skip());
  user32.register('ChildWindowFromPoint', 3, childAt(() => 0));
  user32.register('ChildWindowFromPointEx', 4, childAt(() => emu.readArg(3)));
  user32.register('GetWindowThreadProcessId', 2, () => {
    const hwnd = emu.readArg(0);
    const pidPtr = emu.readArg(1);
    const pid = emu.pid || 1;
    if (pidPtr) emu.memory.writeU32(pidPtr, pid);
    const own = emu.handles.get<WindowInfo>(hwnd);
    return own ? own.ownerThreadId ?? emu.threads[0]?.id ?? pid : pid; // windows of other programs: the process stands in for its thread
  });
}
