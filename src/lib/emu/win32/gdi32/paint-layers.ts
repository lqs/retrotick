import type { Emulator } from '../../emulator';
import { drawWithRop2, R2_COPYPEN } from '../../gdi-rop2';
import type { Box } from '../../rect-list';
import { OPAQUE, PS_GEOMETRIC, PS_NULL } from '../types';
import { ensurePalIndexBuf, getPaletteIdx, isPaletteIndex } from './_helpers';
import { brushFill } from './brush-fill';
import { dcOffset, toCanvasPoint } from './dc-state';
import { drawingColor } from './monochrome';
import type { Outline } from './path-shape';
import { PEN_STYLE, selectedPen, strokeBoxes } from './pen-line';
import type { DCInfo } from './types';

/** Boxes in device coordinates with what they are filled with */
export interface Layer { boxes: Box[]; fill: string | CanvasPattern; paletteColor?: number }

/** The inside of a figure; no layer without a brush */
export function brushLayer(emu: Emulator, dc: DCInfo, boxes: Box[], handle = dc.selectedBrush): Layer[] {
  const brush = emu.getBrush(handle);
  return brush && !brush.isNull ? [{ boxes, fill: brushFill(dc, brush) }] : [];
}

/** Lines drawn with the selected pen; what is between them has the background color */
export function strokeLayers(emu: Emulator, dc: DCInfo, outlines: Outline[]): Layer[] {
  const pen = selectedPen(emu, dc);
  if (!pen || (pen.style & PEN_STYLE) === PS_NULL) return [];
  const { drawn, gaps } = strokeBoxes(dc, pen, outlines), layers = [penLayer(dc, pen.color, drawn)];
  if (gaps.length && dc.bkMode === OPAQUE && !pen.cosmetic && !(pen.style & PS_GEOMETRIC)) layers.unshift({ boxes: gaps, fill: drawingColor(dc, dc.bkColor) });
  return layers;
}
export const penLayer = (dc: DCInfo, color: number, boxes: Box[]): Layer => ({ boxes, fill: drawingColor(dc, color), paletteColor: isPaletteIndex(color) ? color : undefined });

/** Draws layers, as one thing for the raster operation of the DC */
export function paintLayers(emu: Emulator, hdc: number, dc: DCInfo, layers: Layer[]): void {
  const { x, y } = dcOffset(dc), area = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { boxes } of layers) {
    for (const [l, t, r, b] of boxes) {
      area.left = Math.min(area.left, l - x);
      area.top = Math.min(area.top, t - y);
      area.right = Math.max(area.right, r - x);
      area.bottom = Math.max(area.bottom, b - y);
    }
  }
  if (area.left >= area.right) return;
  drawWithRop2(dc, dc.rop2, () => {
    for (const { boxes, fill } of layers) {
      dc.ctx.fillStyle = fill;
      for (const [l, t, r, b] of boxes) dc.ctx.fillRect(l - x, t - y, r - l, b - t);
    }
  }, area);
  if (dc.rop2 === R2_COPYPEN) for (const { boxes, paletteColor } of layers) if (paletteColor !== undefined) noteIndices(dc, boxes, getPaletteIdx(paletteColor), x, y);
  emu.syncDCToCanvas(hdc);
}

/** Remembers which entry of the palette pixels have, whose colors the program can change later */
function noteIndices(dc: DCInfo, boxes: Box[], index: number, x: number, y: number): void {
  const { width, height } = dc.canvas, indices = ensurePalIndexBuf(dc);
  for (const [l, t, r, b] of boxes) {
    const from = toCanvasPoint(dc, l - x, t - y), left = Math.max(0, from.x), right = Math.min(width, from.x + r - l);
    for (let row = Math.max(0, from.y); row < Math.min(height, from.y + b - t) && left < right; row++) indices.fill(index + 1, row * width + left, row * width + right);
  }
}
