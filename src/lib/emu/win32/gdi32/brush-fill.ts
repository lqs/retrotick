import type { BrushInfo, DCInfo } from './types';
import { brushToFillStyle } from '../../win16/gdi-helpers';
import { colorToCSS } from './_helpers';

/** What the canvas fills with to draw a brush: a color, or the pattern in the colors of the DC */
export const brushFill = (dc: DCInfo, brush: BrushInfo): string | CanvasPattern => brushToFillStyle(dc, brush) ?? colorToCSS(brush.color);

/** Lines of the hatched brushes, 8 pixels a line from the top; set bits are drawn */
const HATCHES = [
  [0, 0, 0, 0xFF, 0, 0, 0, 0], // HS_HORIZONTAL
  [0x08, 0x08, 0x08, 0x08, 0x08, 0x08, 0x08, 0x08], // HS_VERTICAL
  [0x80, 0x40, 0x20, 0x10, 0x08, 0x04, 0x02, 0x01], // HS_FDIAGONAL
  [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80], // HS_BDIAGONAL
  [0x08, 0x08, 0x08, 0xFF, 0x08, 0x08, 0x08, 0x08], // HS_CROSS
  [0x81, 0x42, 0x24, 0x18, 0x18, 0x24, 0x42, 0x81], // HS_DIAGCROSS
];

/** Tile of a hatched brush, clear between the lines */
export function hatchPattern(style: number, color: number): OffscreenCanvas {
  const canvas = new OffscreenCanvas(8, 8), ctx = canvas.getContext('2d')!;
  ctx.fillStyle = colorToCSS(color);
  (HATCHES[style] ?? HATCHES[0]).forEach((line, y) => { for (let x = 0; x < 8; x++) if (line & (0x80 >> x)) ctx.fillRect(x, y, 1, 1); });
  return canvas;
}

/** Combine pattern, source and destination by a ternary raster operation; the result replaces the destination */
export function combineRop3(operation: number, pattern: Uint8ClampedArray, source: Uint8ClampedArray | null, target: Uint8ClampedArray): void {
  const table = (operation >>> 16) & 0xFF;
  for (let i = 0; i < target.length; i++) {
    if ((i & 3) === 3) { target[i] = 255; continue; }
    const p = pattern[i], s = source ? source[i] : 0, d = target[i];
    let result = 0;
    for (let term = 0; term < 8; term++) if (table & (1 << term)) result |= (term & 4 ? p : ~p) & (term & 2 ? s : ~s) & (term & 1 ? d : ~d);
    target[i] = result & 0xFF;
  }
}

/** Pixels that a brush gives an area of a DC */
export function brushPixels(dc: DCInfo, brush: BrushInfo | null, x: number, y: number, width: number, height: number): Uint8ClampedArray {
  const ctx = new OffscreenCanvas(width, height).getContext('2d')!;
  ctx.translate(-x, -y);
  ctx.fillStyle = brush && !brush.isNull ? brushFill(dc, brush) : '#000';
  ctx.fillRect(x, y, width, height);
  return ctx.getImageData(0, 0, width, height).data;
}
