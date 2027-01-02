import { isMdiClient, sendTo } from './mdi-client';
import { invalidate, lockUpdate, invalidateTree, placeOf, uncover } from '../../update-area';
import { restack, SWP_NOZORDER } from './stacking';
import type { Emulator } from '../../emulator';
import type { ChildProcessHandle } from '../../start-program';
import type { WindowInfo } from './types';
import { getClientSize, clampToMinTrackSize, clientOrigin } from './_helpers';
import { launchHelpFile } from '../../help-launcher';
import {
  INFINITE, SYS_COLORS, WAIT_TIMEOUT,
  DESKTOP_WINDOW,
} from '../types';

const HWND_BROADCAST = 0xFFFF;

export function registerMisc(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  // GetDoubleClickTime() — returns milliseconds
  user32.register('GetDoubleClickTime', 0, () => 500);


  // DragObject(hwndParent, hwndFrom, wFmt, dwData, hcur) — 5 args
  user32.register('DragObject', 5, () => 0);

  // GetDialogBaseUnits: low word = avg char width, high word = char height
  user32.register('GetDialogBaseUnits', 0, () => (13 << 16) | 7);

  // GetSysColor
  user32.register('GetSysColor', 1, () => {
    const idx = emu.readArg(0);
    return SYS_COLORS[idx] || 0;
  });

  user32.register('GetSysColorBrush', 1, () => {
    const idx = emu.readArg(0);
    const color = SYS_COLORS[idx] ?? SYS_COLORS[15]; // COLOR_BTNFACE fallback
    return emu.handles.alloc('brush', { color, isNull: false });
  });

  const messageBox = (text: string, caption: string, type: number): undefined => {
    console.log(`[MessageBox] "${caption}": ${text} (type=0x${type.toString(16)})`);
    const complete = emu.suspendCall(true);
    emu.showMessageBox(caption, text, type, result => complete(() => result));
    return undefined;
  };
  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    const read = (at: number): string => (!at ? '' : wide ? emu.memory.readUTF16String(at) : emu.memory.readCString(at));
    /** A text, or the number of one in the resources */
    const readOrLoad = (at: number): string => (at && at < 0x10000 ? emu.loadStringResource(at) ?? '' : read(at));
    const show = () => messageBox(read(emu.readArg(1)), read(emu.readArg(2)), emu.readArg(3)); // (owner, text, caption, type)
    user32.register(`MessageBox${suffix}`, 4, show);
    user32.register(`MessageBoxEx${suffix}`, 5, show); // and the language of the buttons
    user32.register(`MessageBoxIndirect${suffix}`, 1, () => { // MSGBOXPARAMS: size, owner, instance, text, caption, style
      const [text, caption, style] = [12, 16, 20].map(offset => emu.memory.readU32(emu.readArg(0) + offset));
      return messageBox(readOrLoad(text), readOrLoad(caption), style);
    });
  }

  user32.register('MessageBeep', 1, () => 1);

  user32.register('MapWindowPoints', 4, () => {
    const hwndFrom = emu.readArg(0);
    const hwndTo = emu.readArg(1);
    const pPoints = emu.readArg(2);
    const cPoints = emu.readArg(3);
    const fromWnd = hwndFrom ? emu.handles.get<WindowInfo>(hwndFrom) : null;
    const toWnd = hwndTo ? emu.handles.get<WindowInfo>(hwndTo) : null;
    const from = clientOrigin(emu, fromWnd);
    const to = clientOrigin(emu, toWnd);
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    for (let i = 0; i < cPoints; i++) {
      const addr = pPoints + i * 8;
      emu.memory.writeU32(addr, (emu.memory.readI32(addr) + dx) | 0);
      emu.memory.writeU32(addr + 4, (emu.memory.readI32(addr + 4) + dy) | 0);
    }
    return ((dx & 0xFFFF) | ((dy & 0xFFFF) << 16)) >>> 0;
  });
  user32.register('ScreenToClient', 2, () => {
    const hwnd = emu.readArg(0);
    const pPoint = emu.readArg(1);
    const wnd = hwnd ? emu.handles.get<WindowInfo>(hwnd) : null;
    const origin = clientOrigin(emu, wnd);
    emu.memory.writeU32(pPoint, (emu.memory.readI32(pPoint) - origin.x) | 0);
    emu.memory.writeU32(pPoint + 4, (emu.memory.readI32(pPoint + 4) - origin.y) | 0);
    return 1;
  });
  user32.register('ClientToScreen', 2, () => {
    const hwnd = emu.readArg(0);
    const pPoint = emu.readArg(1);
    const wnd = hwnd ? emu.handles.get<WindowInfo>(hwnd) : null;
    const origin = clientOrigin(emu, wnd);
    emu.memory.writeU32(pPoint, (emu.memory.readI32(pPoint) + origin.x) | 0);
    emu.memory.writeU32(pPoint + 4, (emu.memory.readI32(pPoint + 4) + origin.y) | 0);
    return 1;
  });
  user32.register('FlashWindow', 2, () => 0);
  // WinHelp(hWndMain, lpszHelp, uCommand, dwData) → BOOL.
  // HELP_QUIT closes any active help window — we have no hwnd-tracking tie
  // back to the emulator, so just no-op (the user can close the viewer).
  // Any other command is treated as "open this file" — the in-page help
  // viewer doesn't navigate to a context/keyword across sessions.
  const HELP_QUIT = 0x0002;
  user32.register('WinHelpA', 4, () => {
    const _hwnd = emu.readArg(0);
    const lpszHelp = emu.readArg(1);
    const uCommand = emu.readArg(2);
    const _dwData = emu.readArg(3);
    if (uCommand === HELP_QUIT) return 1;
    const fileName = lpszHelp ? emu.memory.readCString(lpszHelp) : '';
    if (fileName) launchHelpFile(emu, fileName);
    return 1;
  });
  user32.register('WinHelpW', 4, () => {
    const _hwnd = emu.readArg(0);
    const lpszHelp = emu.readArg(1);
    const uCommand = emu.readArg(2);
    const _dwData = emu.readArg(3);
    if (uCommand === HELP_QUIT) return 1;
    const fileName = lpszHelp ? emu.memory.readUTF16String(lpszHelp) : '';
    if (fileName) launchHelpFile(emu, fileName);
    return 1;
  });
  user32.register('ShowOwnedPopups', 2, () => 1);
  user32.register('WaitForInputIdle', 2, () => { // (process, milliseconds)
    const ready = emu.handles.get<Partial<ChildProcessHandle>>(emu.readArg(0))?.ready;
    if (!ready) return 0;
    const timeout = emu.readArg(1), complete = emu.suspendCall();
    void Promise.race([
      ready.then(() => 0),
      new Promise<number>(resolve => { if (timeout !== INFINITE) setTimeout(() => resolve(WAIT_TIMEOUT), timeout); }),
    ]).then(result => complete(() => result));
    return undefined;
  });
  user32.register('SetProcessDefaultLayout', 1, () => 1);
  user32.register('GetProcessDefaultLayout', 1, () => {
    const ptr = emu.readArg(0);
    if (ptr) emu.memory.writeU32(ptr, 0); // LTR
    return 1;
  });
  user32.register('GetWindowRgn', 2, () => 0); // ERROR
  user32.register('SetWindowRgn', 3, () => {
    // A non-null region means the app defines its own window shape and paints
    // its own frame (skinned apps like Winamp). Mark the window so the chrome
    // renders borderless and the client area spans the whole window.
    const hwnd = emu.readArg(0);
    const hRgn = emu.readArg(1);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (wnd) {
      const was = wnd.shaped;
      wnd.shaped = hRgn !== 0;
      // The shape may arrive after the window was shown (Winamp sets it during
      // init). Re-promote the main window so the canvas drops the non-client
      // area and the chrome re-renders borderless.
      if (wnd.shaped !== was && hwnd === emu.mainWindow) emu.promoteToMainWindow(hwnd, wnd);
    }
    return 1;
  });

  // SetMessageQueue(cMessagesMax) → BOOL — obsolete Win16 holdover, just succeed
  user32.register('SetMessageQueue', 1, () => 1);

  // SetSysColors(cElements, lpaElements, lpaRgbValues) → BOOL
  user32.register('SetSysColors', 3, () => 1);

  // EnumDisplayDevicesA(lpDevice, iDevNum, lpDisplayDevice, dwFlags) → BOOL
  user32.register('EnumDisplayDevicesA', 4, () => {
    const _lpDevice = emu.readArg(0);
    const iDevNum = emu.readArg(1);
    const lpDD = emu.readArg(2);
    if (iDevNum !== 0 || !lpDD) return 0; // only one display
    // DISPLAY_DEVICEA: cb(4) + DeviceName(32) + DeviceString(128) + StateFlags(4) + DeviceID(128) + DeviceKey(128)
    const DISPLAY_DEVICE_ACTIVE = 0x00000001;
    const DISPLAY_DEVICE_PRIMARY_DEVICE = 0x00000004;
    const devName = '\\\\.\\DISPLAY1';
    const devString = 'Emulated Display';
    for (let i = 0; i < 32; i++) emu.memory.writeU8(lpDD + 4 + i, i < devName.length ? devName.charCodeAt(i) : 0);
    for (let i = 0; i < 128; i++) emu.memory.writeU8(lpDD + 36 + i, i < devString.length ? devString.charCodeAt(i) : 0);
    emu.memory.writeU32(lpDD + 164, DISPLAY_DEVICE_ACTIVE | DISPLAY_DEVICE_PRIMARY_DEVICE);
    return 1;
  });

  // EnumDisplayDevicesW(lpDevice, iDevNum, lpDisplayDevice, dwFlags) → BOOL
  user32.register('EnumDisplayDevicesW', 4, () => {
    const _lpDevice = emu.readArg(0);
    const iDevNum = emu.readArg(1);
    const lpDD = emu.readArg(2);
    if (iDevNum !== 0 || !lpDD) return 0; // only one display
    // DISPLAY_DEVICEW: cb(4) + DeviceName(32 WCHAR=64) + DeviceString(128 WCHAR=256) + StateFlags(4) + DeviceID(128 WCHAR=256) + DeviceKey(128 WCHAR=256)
    const DISPLAY_DEVICE_ACTIVE = 0x00000001;
    const DISPLAY_DEVICE_PRIMARY_DEVICE = 0x00000004;
    const devName = '\\\\.\\DISPLAY1';
    const devString = 'Emulated Display';
    const nameOff = lpDD + 4;
    for (let i = 0; i < 32; i++) emu.memory.writeU16(nameOff + i * 2, i < devName.length ? devName.charCodeAt(i) : 0);
    const strOff = lpDD + 4 + 64;
    for (let i = 0; i < 128; i++) emu.memory.writeU16(strOff + i * 2, i < devString.length ? devString.charCodeAt(i) : 0);
    emu.memory.writeU32(lpDD + 4 + 64 + 256, DISPLAY_DEVICE_ACTIVE | DISPLAY_DEVICE_PRIMARY_DEVICE);
    return 1;
  });
  // GetGuiResources: return non-zero count of GDI/USER objects
  user32.register('GetGuiResources', 2, () => {
    const GR_GDIOBJECTS = 0;
    const uiFlags = emu.readArg(1);
    return uiFlags === GR_GDIOBJECTS ? 30 : 20;
  });

  user32.register('LockWindowUpdate', 1, () => (lockUpdate(emu, emu.isDesktopArg(0) ? DESKTOP_WINDOW : emu.readArg(0)) ? 1 : 0));
  user32.register('SetWindowContextHelpId', 2, () => 1);

  const sendMessageTimeout = () => { // (hwnd, message, wParam, lParam, flags, timeout, result)
    const [hwnd, message, wParam, lParam] = [0, 1, 2, 3].map(i => emu.readArg(i)), result = emu.readArg(6);
    const finish = (answer: number) => { if (result) emu.memory.writeU32(result, answer >>> 0); return 1; };
    if (hwnd === HWND_BROADCAST) return finish(0);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!wnd) return 0;
    if (wnd.wndProc) return emu.tailCallWndProc(wnd.wndProc, hwnd, message, wParam, lParam, finish);
    return finish(emu._handleBuiltinMessage?.(hwnd, message, wParam, lParam, false) ?? 0);
  };
  user32.register('SendMessageTimeoutA', 7, sendMessageTimeout);
  user32.register('SendMessageTimeoutW', 7, sendMessageTimeout);

  // CharUpperBuffA(lpsz, cchLength) → DWORD
  user32.register('CharUpperBuffA', 2, () => {
    const lpsz = emu.readArg(0);
    const cchLength = emu.readArg(1);
    for (let i = 0; i < cchLength; i++) {
      const ch = emu.memory.readU8(lpsz + i);
      if (ch >= 0x61 && ch <= 0x7A) emu.memory.writeU8(lpsz + i, ch - 0x20);
    }
    return cchLength;
  });

  // CharLowerBuffA(lpsz, cchLength) → DWORD
  user32.register('CharLowerBuffA', 2, () => {
    const lpsz = emu.readArg(0);
    const cchLength = emu.readArg(1);
    for (let i = 0; i < cchLength; i++) {
      const ch = emu.memory.readU8(lpsz + i);
      if (ch >= 0x41 && ch <= 0x5A) emu.memory.writeU8(lpsz + i, ch + 0x20);
    }
    return cchLength;
  });

  // CharLowerBuffW(lpsz, cchLength) → DWORD (number of chars processed)
  user32.register('CharLowerBuffW', 2, () => {
    const lpsz = emu.readArg(0);
    const cchLength = emu.readArg(1);
    for (let i = 0; i < cchLength; i++) {
      const ch = emu.memory.readU16(lpsz + i * 2);
      if (ch >= 0x41 && ch <= 0x5A) emu.memory.writeU16(lpsz + i * 2, ch + 0x20);
    }
    return cchLength;
  });

  // SetMenuDefaultItem — moved to menu.ts

  // CascadeWindows(hwndParent, wHow, lpRect, cKids, lpKids) → WORD
  user32.register('CascadeWindows', 5, () => 0);

  // TileWindows(hwndParent, wHow, lpRect, cKids, lpKids) → WORD
  user32.register('TileWindows', 5, () => 0);

  // GetShellWindow() → HWND
  user32.register('GetShellWindow', 0, () => 0);

  // GetMenuItemInfoW — moved to menu.ts

  // SendMessageTimeoutW(hwnd, Msg, wParam, lParam, fuFlags, uTimeout) → LRESULT
  // AllowSetForegroundWindow(dwProcessId) → BOOL
  user32.register('AllowSetForegroundWindow', 1, () => 1);

  // RegisterHotKey: return TRUE (success)
  user32.register('RegisterHotKey', 4, () => 1);

  // RegisterTasklist(hWnd) → BOOL — undocumented Shell hook, always succeed
  user32.register('RegisterTasklist', 1, () => 1);

  user32.register('IsWindowUnicode', 1, () => (emu.handles.get<WindowInfo>(emu.readArg(0))?.unicode ? 1 : 0));

  // ExitWindowsEx(uFlags, dwReserved) → BOOL
  user32.register('ExitWindowsEx', 2, () => 1);

  // CopyIcon(hIcon) → HICON — just return the same handle
  user32.register('CopyIcon', 1, () => emu.readArg(0));


  // SetWinEventHook(eventMin, eventMax, hmodWinEventProc, pfnWinEventProc, idProcess, idThread, dwFlags) → HWINEVENTHOOK
  user32.register('SetWinEventHook', 7, () => emu.handles.alloc('wineventhook', {}));

  // UnhookWinEvent(hWinEventHook) → BOOL
  user32.register('UnhookWinEvent', 1, () => 1);
}
