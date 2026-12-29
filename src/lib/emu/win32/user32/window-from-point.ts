import type { Emulator } from '../../emulator';
import { WS_DISABLED, WS_VISIBLE } from '../types';
import { clientOrigin } from './_helpers';
import { secondaryWindows } from './top-level';
import type { WindowInfo } from './types';

/** The visible and enabled child under a point of the client area, however deep, or the window itself */
function deepestChild(emu: Emulator, wnd: WindowInfo, x: number, y: number): number {
  for (const hwnd of wnd.childList ?? []) {
    const child = emu.handles.get<WindowInfo>(hwnd);
    if (!child || !(child.style & WS_VISIBLE) || child.style & WS_DISABLED) continue;
    const inX = x - child.x, inY = y - child.y;
    if (inX >= 0 && inY >= 0 && inX < child.width && inY < child.height) return deepestChild(emu, child, inX, inY);
  }
  return wnd.hwnd;
}

/** The window of this process at a point of the screen, or 0 */
export function windowFromPoint(emu: Emulator, x: number, y: number): number {
  const main = emu.handles.get<WindowInfo>(emu.mainWindow);
  const topLevel = [...secondaryWindows(emu)].reverse();
  if (main?.visible) topLevel.push(main);
  for (const wnd of topLevel) {
    if (x < wnd.x || y < wnd.y || x >= wnd.x + wnd.width || y >= wnd.y + wnd.height) continue;
    const origin = clientOrigin(emu, wnd);
    return deepestChild(emu, wnd, x - origin.x, y - origin.y);
  }
  return 0;
}
