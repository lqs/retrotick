import type { BrushInfo, DCInfo } from './types';
import { OPAQUE } from '../types';
import { colorToCSS, colorToRGB } from './_helpers';
import { deviceColor, drawingColor } from './monochrome';

const BS_HATCHED = 2;

/** The tile of a brush in the colors of the DC */
function tileOf(dc: DCInfo, brush: BrushInfo, pattern: OffscreenCanvas | HTMLCanvasElement): OffscreenCanvas | HTMLCanvasElement {
  const hatched = brush.style === BS_HATCHED;
  if (!brush.monochrome && !(hatched && (dc.bkMode === OPAQUE || dc.monochrome))) return pattern;
  const { width, height } = pattern, tile = new OffscreenCanvas(width, height), ctx = tile.getContext('2d')!;
  if (hatched) {
    if (dc.bkMode === OPAQUE) {
      ctx.fillStyle = drawingColor(dc, dc.bkColor);
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(dc.monochrome ? hatchPattern(brush.hatch ?? 0, deviceColor(dc, brush.color)) : pattern, 0, 0);
    return tile;
  }
  const image = (pattern.getContext('2d') as OffscreenCanvasRenderingContext2D).getImageData(0, 0, width, height), px = image.data;
  const text = colorToRGB(deviceColor(dc, dc.textColor)), back = colorToRGB(deviceColor(dc, dc.bkColor));
  for (let i = 0; i < px.length; i += 4) px.set(px[i] < 128 ? text : back, i);
  ctx.putImageData(image, 0, 0);
  return tile;
}

/** What the canvas fills with to draw a brush: a color, or the pattern */
export function brushFill(dc: DCInfo, brush: BrushInfo): string | CanvasPattern {
  const { patternBitmap: pattern } = brush;
  const fill = pattern?.width && pattern.height ? dc.ctx.createPattern(tileOf(dc, brush, pattern), 'repeat') : null;
  if (!fill) return drawingColor(dc, brush.color);
  if (dc.brushOrgX || dc.brushOrgY) fill.setTransform(new DOMMatrix([1, 0, 0, 1, dc.brushOrgX ?? 0, dc.brushOrgY ?? 0]));
  return fill;
}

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
