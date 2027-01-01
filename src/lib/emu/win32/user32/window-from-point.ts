import type { Emulator } from '../../emulator';
import { WS_DISABLED, WS_EX_TRANSPARENT, WS_VISIBLE } from '../types';
import { clientInset, clientOrigin } from './_helpers';
import { secondaryWindows } from './top-level';
import type { WindowInfo } from './types';

const CWP_SKIPINVISIBLE = 1, CWP_SKIPDISABLED = 2, CWP_SKIPTRANSPARENT = 4;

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

/** The first direct child from the top at a point of the client area, or the window itself; 0 outside of it */
export function childFromPoint(emu: Emulator, hwnd: number, x: number, y: number, skip: number): number {
  const wnd = emu.handles.getType(hwnd) === 'window' ? emu.handles.get<WindowInfo>(hwnd) : null;
  if (!wnd) return 0;
  const inset = clientInset(wnd);
  if (x < 0 || y < 0 || x >= wnd.width - inset.x - inset.right || y >= wnd.height - inset.y - inset.bottom) return 0;
  return (wnd.childList ?? []).find(handle => {
    const child = emu.handles.get<WindowInfo>(handle);
    if (!child || x < child.x || y < child.y || x >= child.x + child.width || y >= child.y + child.height) return false;
    return !(skip & CWP_SKIPINVISIBLE && !(child.style & WS_VISIBLE)) && !(skip & CWP_SKIPDISABLED && child.style & WS_DISABLED)
      && !(skip & CWP_SKIPTRANSPARENT && child.exStyle & WS_EX_TRANSPARENT);
  }) ?? hwnd;
}
