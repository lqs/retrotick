import type { Emulator } from '../../emulator';
import type { Box } from '../../rect-list';
import { eachMarked, invalidate, mustPaint, takePaint, updateArea, validate } from '../../update-area';
import { kindOf } from '../gdi32/clip';
import { setClip } from '../gdi32/dc-state';
import { bounds, boxShape, combine, EVERYWHERE, inFirstOnly, type Shape } from '../gdi32/region-shape';
import type { RegionInfo } from '../gdi32/types';
import { ERROR_REGION, WM_ERASEBKGND, WM_NCPAINT, WM_PAINT } from '../types';
import { isPageControl } from './_helpers';
import type { WindowInfo } from './types';

/** Instead of a region */
const WHOLE_FRAME = 1;
const RDW_FRAME = 0x400;
const RDW_INVALIDATE = 1, RDW_INTERNALPAINT = 2, RDW_ERASE = 4, RDW_VALIDATE = 8, RDW_NOCHILDREN = 0x40, RDW_ALLCHILDREN = 0x80;
export const RDW_UPDATENOW = 0x100;

/** Has the program erase the background, and goes on with its answer */
type Erase = (wnd: WindowInfo, hdc: number, after: (erased: number) => number) => number | undefined;

/** Begin painting: the DC is limited to the area to paint, and its background erased by the window if need be */
export function startPaint(
  emu: Emulator, hwnd: number, begun: (hdc: number, box: Box, stillToErase: boolean) => number,
  erase: Erase = (wnd, hdc, after) => emu.tailCallWndProc(wnd.wndProc, hwnd, WM_ERASEBKGND, hdc, 0, after),
): number | undefined {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd) return begun(emu.beginPaint(hwnd, false), [0, 0, 0, 0], false);
  if (wnd.needsFrame) {
    wnd.needsFrame = false;
    if (wnd.wndProc && !isPageControl(wnd)) emu.callWndProc(wnd.wndProc, hwnd, WM_NCPAINT, WHOLE_FRAME, 0);
  }
  const mustErase = !!wnd.needsErase, area = updateArea(wnd);
  if (!area.length) invalidate(wnd); // painting without having been asked to: allow all of it
  const box = bounds(updateArea(wnd)), hdc = emu.beginPaint(hwnd, mustErase && !wnd.wndProc);
  if (!mustErase || !wnd.wndProc) return begun(hdc, box, false);
  return erase(wnd, hdc, erased => begun(hdc, box, !erased));
}

export function registerUpdateRegion(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL'), { memory } = emu;
  const theWindow = () => emu.handles.get<WindowInfo>(emu.readArg(0));
  const region = (arg: number) => emu.handles.get<RegionInfo>(emu.readArg(arg));
  const rectShape = (at: number): Shape | null => {
    if (!at) return null;
    const [left, top, right, bottom] = [0, 4, 8, 12].map(offset => memory.readI32(at + offset));
    return left < right && top < bottom ? boxShape(left, top, right, bottom) : [];
  };

  // Many 32-bit programs invalidate while they paint, and would never stop; a 16-bit one may open a dialog there
  const accepts = (wnd: WindowInfo) => emu.isNE || !wnd.painting;
  const invalidateArea = (read: () => Shape | null) => () => {
    const wnd = theWindow();
    if (wnd) eachMarked(emu, wnd, read(), 'default', (target, area) => { if (accepts(target)) invalidate(target, area, !!emu.readArg(2)); });
    return wnd || !emu.readArg(0) ? 1 : 0;
  };
  const validateArea = (read: () => Shape | null) => () => {
    const wnd = theWindow();
    if (wnd) validate(wnd, read());
    return wnd ? 1 : 0;
  };
  const fromRect = () => rectShape(emu.readArg(1)), fromRegion = () => region(1)?.shape ?? null;
  user32.register('InvalidateRect', 3, invalidateArea(fromRect));
  user32.register('InvalidateRgn', 3, invalidateArea(fromRegion));
  user32.register('ValidateRect', 2, validateArea(fromRect));
  user32.register('ValidateRgn', 2, validateArea(fromRegion));

  user32.register('GetUpdateRect', 3, () => {
    const wnd = theWindow(), area = wnd ? updateArea(wnd) : [], at = emu.readArg(1);
    if (at) bounds(area).forEach((value, i) => memory.writeU32(at + i * 4, value));
    return area.length ? 1 : 0;
  });
  user32.register('GetUpdateRgn', 3, () => {
    const wnd = theWindow(), target = region(1);
    if (!wnd || !target?.shape) return ERROR_REGION;
    target.shape = updateArea(wnd);
    return kindOf(target.shape);
  });
  user32.register('ExcludeUpdateRgn', 2, () => {
    const dc = emu.getDC(emu.readArg(0)), wnd = emu.handles.get<WindowInfo>(emu.readArg(1));
    if (!dc || !wnd) return ERROR_REGION;
    setClip(dc, combine(dc.clip ?? EVERYWHERE, updateArea(wnd), inFirstOnly));
    return kindOf(dc.clip ?? []);
  });

  user32.register('RedrawWindow', 4, () => { // (hwnd, rect, region, flags)
    const wnd = theWindow(), flags = emu.readArg(3);
    if (!wnd) return emu.readArg(0) ? 0 : 1;
    const area = region(2)?.shape ?? fromRect();
    eachMarked(emu, wnd, area, flags & RDW_ALLCHILDREN ? 'all' : flags & RDW_NOCHILDREN ? 'none' : 'default', (target, part) => {
      if (flags & RDW_VALIDATE) validate(target, part);
      else if (flags & (RDW_INVALIDATE | RDW_INTERNALPAINT) && accepts(target)) {
        invalidate(target, part, !!(flags & RDW_ERASE));
        if (flags & RDW_FRAME) target.needsFrame = true;
      }
    });
    if (!(flags & RDW_UPDATENOW) || !mustPaint(emu, wnd) || !wnd.visible || !wnd.wndProc || wnd.painting) return 1;
    takePaint(wnd);
    return emu.tailCallWndProc(wnd.wndProc, wnd.hwnd, WM_PAINT, 0, 0, () => 1);
  });
}
