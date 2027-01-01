import type { Emulator } from '../../emulator';
import { STOCK_BASE } from './_helpers';
import { scaleOf } from './scaling';
import type { DCInfo, PenInfo } from './types';

type Context = DCInfo['ctx'];

/** The selected pen with its width in pixels. Cosmetic pens, as those of width 0, are never scaled. */
export function selectedPen(emu: Emulator, dc: DCInfo): PenInfo | null {
  const pen = emu.getPen(dc.selectedPen);
  if (!pen || pen.cosmetic || dc.selectedPen >= STOCK_BASE) return pen;
  const scale = Math.abs(scaleOf(dc).x);
  return scale === 1 ? pen : { ...pen, width: Math.round(pen.width * scale) };
}

/** Calls `visit` for the pixels of a line, both ends included */
function forEachPixel(x0: number, y0: number, x1: number, y1: number, visit: (x: number, y: number) => void): void {
  const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  while (true) {
    visit(x0, y0);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x0 += sx; }
    if (e2 < dx) { err += dx; y0 += sy; }
  }
}

/** A line with round ends: the area a disc covers on its way. That is one run of pixels in each row. */
function wideLine(ctx: Context, x0: number, y0: number, x1: number, y1: number, width: number): void {
  const radius = width / 2, first = -(width >> 1);
  const disc = Array.from({ length: width }, (_, row) => {
    const half = Math.sqrt(radius * radius - (row + 0.5 - radius) ** 2);
    return [Math.ceil(radius - half - 0.5), Math.floor(radius + half - 0.5)];
  });
  const rows = new Map<number, [number, number]>();
  forEachPixel(x0, y0, x1, y1, (x, y) => disc.forEach(([from, to], row) => {
    const left = x + first + from, right = x + first + to, run = rows.get(y + first + row);
    if (!run) rows.set(y + first + row, [left, right]);
    else {
      if (left < run[0]) run[0] = left;
      if (right > run[1]) run[1] = right;
    }
  }));
  for (const [y, [left, right]] of rows) ctx.fillRect(left, y, right - left + 1, 1);
}

/** Draws a line without smoothing in the fill color */
export function penLine(ctx: Context, x0: number, y0: number, x1: number, y1: number, width = 1): void {
  if (width > 1) wideLine(ctx, x0, y0, x1, y1, width);
  else forEachPixel(x0, y0, x1, y1, (x, y) => ctx.fillRect(x, y, 1, 1));
}

/** The same with a pen of one pixel, also writing to the palette index buffer */
export function penLineWithIndex(
  ctx: Context, x0: number, y0: number, x1: number, y1: number, indices: Uint8Array, width: number, height: number, indexPlusOne: number,
): void {
  forEachPixel(x0, y0, x1, y1, (x, y) => {
    ctx.fillRect(x, y, 1, 1);
    if (x >= 0 && x < width && y >= 0 && y < height) indices[y * width + x] = indexPlusOne;
  });
}
