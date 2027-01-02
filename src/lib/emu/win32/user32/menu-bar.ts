import { invalidate } from '../../update-area';
import type { Emulator } from '../../emulator';
import { WM_INITMENU, WM_INITMENUPOPUP, WM_SIZE } from '../types';
import { getClientSize } from './_helpers';
import { drawMenuItems } from './menu-pictures';
import type { WindowInfo } from './types';

/** The menu bar appeared or went away, which changes the height of the client area */
export function menuBarChanged(emu: Emulator, wnd: WindowInfo): number | undefined {
  const { cw, ch } = getClientSize(wnd.style, wnd.hMenu !== 0, wnd.width, wnd.height, !!wnd.win16, wnd.shaped);
  if (wnd.hwnd === emu.mainWindow) emu.setupCanvasSize(cw, ch);
  invalidate(wnd, null, true);
  emu.onWindowChange?.(wnd);
  if (!wnd.visible || !wnd.wndProc) return 1;
  return emu.tailCallWndProc(wnd.wndProc, wnd.hwnd, WM_SIZE, 0, (ch & 0xFFFF) << 16 | (cw & 0xFFFF), () => 1);
}

/** Let the program bring a menu up to date before it opens. `bar`: the menu bar it belongs to, or 0 */
export function initMenuPopup(emu: Emulator, hwnd: number, menu: number, index: number, bar = 0): void {
  const proc = emu.handles.get<WindowInfo>(hwnd)?.wndProc;
  if (!proc) return;
  const { waitingForMessage } = emu, esp = emu.cpu?.reg[4], eip = emu.cpu?.eip;
  emu.waitingForMessage = false;
  if (bar) emu.callWndProc(proc, hwnd, WM_INITMENU, bar, 0);
  emu.callWndProc(proc, hwnd, WM_INITMENUPOPUP, menu, index);
  drawMenuItems(emu, hwnd, menu);
  if (emu.cpu) { emu.cpu.reg[4] = esp; emu.cpu.eip = eip; }
  emu.waitingForMessage = waitingForMessage;
}
