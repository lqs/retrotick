import type { Emulator } from '../../emulator';
import { HTCAPTION, SC_MOVE, WM_EXITSIZEMOVE, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_MOVE, WM_NCHITTEST, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WS_CHILD } from '../types';
import { clientOrigin } from './_helpers';
import type { WindowInfo } from './types';

const pack = (x: number, y: number): number => ((y & 0xFFFF) << 16 | x & 0xFFFF) >>> 0;

/** A window that paints its frame is asked where its title bar is. Undefined when that is not the question */
export function pressOnFrame(emu: Emulator, wnd: WindowInfo, message: number, lParam: number, otherwise: () => number | undefined, after: (ret: number) => number | undefined): { answer: number | undefined } | undefined {
  if (!wnd.shaped || !wnd.wndProc || wnd.style & WS_CHILD || (message !== WM_LBUTTONDOWN && message !== WM_LBUTTONDBLCLK)) return undefined;
  const origin = clientOrigin(emu, wnd), place = pack(origin.x + (lParam << 16 >> 16), origin.y + (lParam >> 16)), { wndProc, hwnd } = wnd;
  return { answer: emu.tailCallWndProc(wndProc, hwnd, WM_NCHITTEST, 0, place, hit =>
    (hit === HTCAPTION ? emu.tailCallWndProc(wndProc, hwnd, message === WM_LBUTTONDOWN ? WM_NCLBUTTONDOWN : WM_NCLBUTTONDBLCLK, HTCAPTION, place, after) : otherwise())) };
}

/** The window follows the pointer from now on, until the button is released */
export function startMove(emu: Emulator, hwnd: number): void {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd || wnd.maximized) return;
  emu.capturedWindow = 0;
  emu.moving = { hwnd, x: wnd.x - emu.pagePointer.x, y: wnd.y - emu.pagePointer.y };
}

export const isMoveCommand = (command: number): boolean => command === (SC_MOVE | HTCAPTION);

/** The pointer moved, in pixels of the page; `held` tells whether the button is still down */
export function followPointer(emu: Emulator, x: number, y: number, held: boolean): void {
  const { moving } = emu, wnd = moving && emu.handles.get<WindowInfo>(moving.hwnd);
  if (!moving || !wnd) { emu.moving = undefined; return; }
  if (held) {
    wnd.x = Math.round(moving.x + x);
    wnd.y = Math.round(moving.y + y);
    if (wnd.hwnd === emu.mainWindow) emu.onWindowChange?.(wnd);
    emu.notifyControlOverlays();
    return;
  }
  emu.moving = undefined;
  const origin = clientOrigin(emu, wnd);
  emu.postMessage(wnd.hwnd, WM_MOVE, 0, pack(origin.x, origin.y));
  emu.postMessage(wnd.hwnd, WM_EXITSIZEMOVE, 0, 0);
}
