// Static controls that are only a rectangle or a frame. They are part of the picture of their window, because
// programs draw over them, on the control itself or on its parent

import type { Emulator } from '../../emulator';
import { invalidate } from '../../update-area';
import {
  SS_BLACKFRAME, SS_BLACKRECT, SS_GRAYFRAME, SS_GRAYRECT, SS_TYPEMASK, SS_WHITEFRAME, SS_WHITERECT, WS_CLIPCHILDREN,
} from '../types';
import { clientSize } from './_helpers';
import { isInModalDialog } from './top-level';
import type { WindowInfo } from './types';

const BLACK = '#000', GRAY = '#808080', WHITE = '#FFF';
const COLORS: Record<number, string> = {
  [SS_BLACKRECT]: BLACK, [SS_GRAYRECT]: GRAY, [SS_WHITERECT]: WHITE,
  [SS_BLACKFRAME]: BLACK, [SS_GRAYFRAME]: GRAY, [SS_WHITEFRAME]: WHITE,
};

/** Modal dialogs have no picture of their own: there the page shows the control */
export const isPaintedArea = (emu: Emulator, wnd: WindowInfo): boolean =>
  !emu.isNE && !!emu.cpu && (wnd.classInfo.baseClassName ?? wnd.classInfo.className).toUpperCase() === 'STATIC'
  && (wnd.style & SS_TYPEMASK) in COLORS && !isInModalDialog(emu, wnd);

export function paintArea(emu: Emulator, wnd: WindowInfo): void {
  const hdc = emu.getWindowDC(wnd.hwnd), dc = emu.getDC(hdc);
  if (!dc) return;
  const { cw, ch } = clientSize(wnd), type = wnd.style & SS_TYPEMASK;
  dc.ctx.save();
  dc.ctx.fillStyle = COLORS[type];
  const edges = type < SS_BLACKFRAME ? [[0, 0, cw, ch]] : [[0, 0, cw, 1], [0, ch - 1, cw, 1], [0, 0, 1, ch], [cw - 1, 0, 1, ch]];
  for (const [x, y, width, height] of edges) dc.ctx.fillRect(x, y, width, height);
  dc.ctx.restore();
  emu.syncDCToCanvas(hdc);
}

/** A window that draws over its children has painted: they come after it */
export function invalidateAreas(emu: Emulator, parent: WindowInfo): void {
  if (parent.style & WS_CLIPCHILDREN) return;
  for (const hwnd of parent.childList ?? []) {
    const child = emu.handles.get<WindowInfo>(hwnd);
    if (child?.visible && isPaintedArea(emu, child)) invalidate(child);
  }
}
