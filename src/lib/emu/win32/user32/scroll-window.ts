import { invalidate } from '../../update-area';
import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import { dcGetImageData, dcPutImageData } from '../../emu-window';
import { logicalToDevice } from '../gdi32/map-mode';

const SW_SCROLLCHILDREN = 1, SW_INVALIDATE = 2, SW_ERASE = 4;
const SIMPLEREGION = 2;

interface Rect { left: number; top: number; right: number; bottom: number }

/** ScrollWindow, ScrollWindowEx and ScrollDC */
export function registerScrollWindow(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL'), { memory } = emu;
  const readRect = (at: number): Rect => ({ left: memory.readI32(at), top: memory.readI32(at + 4), right: memory.readI32(at + 8), bottom: memory.readI32(at + 12) });
  const writeRect = (at: number, { left, top, right, bottom }: Rect) => [left, top, right, bottom].forEach((value, i) => memory.writeU32(at + i * 4, value >>> 0));

  // Invalid areas are tracked per window, so the repaint covers the scrolled content
  const scrollWindow = (dx: number, dy: number, children: boolean, invalid: boolean, erase: boolean): WindowInfo | null => {
    const wnd = emu.handles.get<WindowInfo>(emu.readArg(0));
    if (!wnd) return null;
    if (children) {
      for (const child of wnd.childList ?? []) {
        const info = emu.handles.get<WindowInfo>(child);
        if (info) { info.x += dx; info.y += dy; }
      }
      emu.notifyControlOverlays();
    }
    if (invalid) invalidate(wnd);
    if (erase) wnd.needsErase = true;
    return wnd;
  };
  user32.register('ScrollWindow', 5, () => // (hwnd, dx, dy, scroll, clip)
    (scrollWindow(emu.readArg(1) | 0, emu.readArg(2) | 0, !emu.readArg(3), true, true) ? 1 : 0));
  user32.register('ScrollWindowEx', 8, () => { // (hwnd, dx, dy, scroll, clip, region, update, flags)
    const flags = emu.readArg(7), update = emu.readArg(6);
    const wnd = scrollWindow(emu.readArg(1) | 0, emu.readArg(2) | 0, !!(flags & SW_SCROLLCHILDREN), !!(flags & SW_INVALIDATE), !!(flags & SW_ERASE));
    if (!wnd) return 0;
    if (update) writeRect(update, { left: 0, top: 0, right: wnd.width, bottom: wnd.height });
    return SIMPLEREGION;
  });

  user32.register('ScrollDC', 7, () => { // (hdc, dx, dy, scroll, clip, region, update)
    const dc = emu.getDC(emu.readArg(0)), dx = emu.readArg(1) | 0, dy = emu.readArg(2) | 0, update = emu.readArg(6);
    if (!dc) return 0;
    const wnd = emu.handles.get<WindowInfo>(dc.hwnd);
    const full = { left: 0, top: 0, right: wnd?.width ?? dc.canvas.width, bottom: wnd?.height ?? dc.canvas.height };
    const clip = emu.readArg(4) ? readRect(emu.readArg(4)) : full, scroll = emu.readArg(3) ? readRect(emu.readArg(3)) : clip;
    const target = {
      left: Math.max(scroll.left + dx, clip.left), top: Math.max(scroll.top + dy, clip.top),
      right: Math.min(scroll.right + dx, clip.right), bottom: Math.min(scroll.bottom + dy, clip.bottom),
    };
    const from = logicalToDevice(dc, target.left - dx, target.top - dy), to = logicalToDevice(dc, target.left, target.top);
    const end = logicalToDevice(dc, target.right, target.bottom), width = end.x - to.x, height = end.y - to.y;
    if (width > 0 && height > 0) {
      dcPutImageData(dc, dcGetImageData(dc, from.x, from.y, width, height), to.x, to.y);
      emu.syncDCToCanvas(emu.readArg(0));
    }
    if (update) {
      // The strip that nothing was moved into; with a move in both directions all of it
      const visible = { left: Math.max(scroll.left, clip.left), top: Math.max(scroll.top, clip.top), right: Math.min(scroll.right, clip.right), bottom: Math.min(scroll.bottom, clip.bottom) };
      if (!dx) { if (dy < 0) visible.top = Math.max(visible.top, visible.bottom + dy); else visible.bottom = Math.min(visible.bottom, visible.top + dy); }
      if (!dy) { if (dx < 0) visible.left = Math.max(visible.left, visible.right + dx); else visible.right = Math.min(visible.right, visible.left + dx); }
      writeRect(update, visible);
    }
    return 1;
  });
}
