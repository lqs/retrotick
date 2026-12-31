import type { Emulator } from '../emulator';
import type { DCInfo } from '../win32/gdi32/types';
import { brushFill } from '../win32/gdi32/brush-fill';

/** Fill a rectangle with a brush handle, ignoring the DC's selected brush and ROP2 mode */
export function fillRectWithBrush(emu: Emulator, dc: DCInfo, hBrush: number, x: number, y: number, w: number, h: number): void {
  const brush = emu.getBrush(hBrush);
  if (!brush || brush.isNull) return;
  dc.ctx.fillStyle = brushFill(dc, brush);
  dc.ctx.fillRect(x, y, w, h);
}
