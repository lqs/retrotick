import { invalidate } from '../../update-area';
import type { Emulator } from '../../emulator';
import { WS_CHILD } from '../types';
import type { WindowInfo } from './types';

export const SWP_NOZORDER = 4;
const HWND_TOP = 0, HWND_BOTTOM = 1, HWND_TOPMOST = 0xFFFFFFFF, HWND_NOTOPMOST = 0xFFFFFFFE;

/** Put a child window behind another one, or at the top or bottom of its siblings */
export function restack(emu: Emulator, hwnd: number, after: number): void {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  const siblings = wnd && wnd.style & WS_CHILD ? emu.handles.get<WindowInfo>(wnd.parent)?.childList : null; // from the top down
  const before = siblings?.indexOf(hwnd) ?? -1;
  if (!wnd || !siblings || before < 0 || after === hwnd) return;
  siblings.splice(before, 1);
  const other = siblings.indexOf(after);
  const place = [HWND_TOP, HWND_TOPMOST, HWND_NOTOPMOST].includes(after) ? 0 : after === HWND_BOTTOM ? siblings.length : other < 0 ? before : other + 1;
  siblings.splice(place, 0, hwnd);
  if (place === before || !wnd.visible) return;
  // What was covered comes to light: of this window when it rose, otherwise of those it was in front of
  const uncovered = place < before ? [hwnd] : siblings.slice(before, place);
  for (const sibling of uncovered) {
    const info = emu.handles.get<WindowInfo>(sibling);
    if (!info?.visible || info.x >= wnd.x + wnd.width || wnd.x >= info.x + info.width || info.y >= wnd.y + wnd.height || wnd.y >= info.y + info.height) continue;
    invalidate(info, null, true);
  }
}
