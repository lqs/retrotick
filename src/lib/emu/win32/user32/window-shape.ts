import type { Emulator } from '../../emulator';
import { invalidateTree } from '../../update-area';
import { kindOf } from '../gdi32/clip';
import { bounds, boxShape, combine, inBoth, move, sameShape } from '../gdi32/region-shape';
import type { RegionInfo } from '../gdi32/types';
import { ERROR_REGION } from '../types';
import { refreshSecondaryWindow } from './top-level';
import type { WindowInfo } from './types';

/** What the page cuts a window down to, as CSS; undefined while all of it shows */
export function shapeClip({ region, width, height }: WindowInfo): string | undefined {
  if (!region) return undefined;
  const whole = boxShape(0, 0, width, height), shown = combine(region, whole, inBoth);
  return sameShape(shown, whole) ? undefined : `path("${shown.map(([l, t, r, b]) => `M${l} ${t}H${r}V${b}H${l}Z`).join('') || 'M0 0'}")`;
}

/** Windows that are not rectangular. The region counts from the corner of the window, not of its client area */
export function registerWindowShape(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  user32.register('SetWindowRgn', 3, () => { // (window, region, redraw)
    const hwnd = emu.readArg(0), handle = emu.readArg(1), wnd = emu.handles.get<WindowInfo>(hwnd), region = emu.handles.get<RegionInfo>(handle)?.shape;
    if (!wnd || (handle && !region)) return 0;
    const before = wnd.region;
    wnd.region = region && move(region, 0, 0);
    if (handle) emu.handles.free(handle); // it belongs to the system now
    if (before ? region && sameShape(before, region) : !region) return 1;
    if (emu.readArg(2) && wnd.visible) invalidateTree(emu, wnd);
    if (hwnd === emu.mainWindow) emu.onWindowChange?.(wnd);
    else refreshSecondaryWindow(emu, hwnd);
    return 1;
  });
  user32.register('GetWindowRgn', 2, () => { // (window, region to fill)
    const region = emu.handles.get<WindowInfo>(emu.readArg(0))?.region, target = emu.handles.get<RegionInfo>(emu.readArg(1));
    if (!region || !target) return ERROR_REGION;
    target.shape = move(region, 0, 0);
    return kindOf(region);
  });
  user32.register('GetWindowRgnBox', 2, () => {
    const region = emu.handles.get<WindowInfo>(emu.readArg(0))?.region, at = emu.readArg(1);
    if (!region || !at) return ERROR_REGION;
    bounds(region).forEach((value, i) => emu.memory.writeU32(at + i * 4, value >>> 0));
    return kindOf(region);
  });
}
