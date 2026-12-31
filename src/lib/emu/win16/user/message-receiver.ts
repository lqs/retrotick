import type { Emulator, WinMsg } from '../../emulator';
import { choosesCursor, setClassCursor, setCursorParam } from '../../win32/user32/cursor';
import type { WindowInfo } from '../../win32/user32/types';
import { WM_COMMAND, WM_SETCURSOR, WM_TIMER } from '../../win32/types';

/** The procedure of the program that DispatchMessage calls for a message, and with what; null when there is none */
export function receiverOf(emu: Emulator, { hwnd, message, wParam, lParam }: WinMsg): { proc: number; message: WinMsg } | null {
  // A timer may have a function of its own
  if (message === WM_TIMER && lParam) return { proc: lParam, message: { hwnd, message, wParam, lParam: Date.now() & 0xFFFFFFFF } };
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd) return null;
  // Toolbars and status bars pass the notifications of the controls inside them on
  if (message === WM_COMMAND && lParam && ['TOOLBARWINDOW', 'MSCTLS_STATUSBAR'].includes(wnd.classInfo?.className?.toUpperCase())) {
    const parent = emu.handles.get<WindowInfo>(wnd.parent);
    if (parent?.wndProc) return { proc: parent.wndProc, message: { hwnd: wnd.parent, message, wParam, lParam } };
  }
  if (choosesCursor(emu, message)) {
    const param = setCursorParam(message);
    if (wnd.wndProc) emu.callWndProc16(wnd.wndProc, hwnd, WM_SETCURSOR, hwnd, param);
    else setClassCursor(emu, hwnd, param);
  }
  return wnd.wndProc ? { proc: wnd.wndProc, message: { hwnd, message, wParam, lParam } } : null;
}
