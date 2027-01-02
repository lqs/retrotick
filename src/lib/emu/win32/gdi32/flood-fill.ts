import type { Emulator } from '../../emulator';
import type { Box } from '../../rect-list';
import { deviceColor } from './monochrome';
import { dcOffset, toCanvasPoint } from './dc-state';
import { brushLayer, paintLayers } from './paint-layers';
import { contains } from './region-shape';
import { toDrawing } from './scaling';
import type { DCInfo } from './types';

const FLOODFILLBORDER = 0, FLOODFILLSURFACE = 1;

/** The pixels that are reached from a point, as one box for each run; null when the point itself is not to be filled */
function reached(dc: DCInfo, x: number, y: number, color: number, mode: number): Box[] | null {
  const { width, height } = dc.canvas;
  if (x < 0 || x >= width || y < 0 || y >= height) return null;
  const pixels = new Uint32Array(dc.ctx.getImageData(0, 0, width, height).data.buffer), wanted = color & 0xFFFFFF, done = new Uint8Array(width * height);
  const open = (at: number) => !done[at] && ((pixels[at] & 0xFFFFFF) === wanted) === (mode === FLOODFILLSURFACE);
  if (!open(y * width + x)) return null;
  const boxes: Box[] = [], waiting = [x, y];
  while (waiting.length) {
    const row = waiting.pop()!, start = row * width;
    let left = waiting.pop()!, right = left;
    if (!open(start + left)) continue;
    while (left > 0 && open(start + left - 1)) left--;
    while (right < width && open(start + right)) right++;
    done.fill(1, start + left, start + right);
    boxes.push([left, row, right, row + 1]);
    for (const next of [row - 1, row + 1]) {
      if (next < 0 || next >= height) continue;
      for (let at = left, before = false; at < right; at++) {
        const now = open(next * width + at);
        if (now && !before) waiting.push(at, next);
        before = now;
      }
    }
  }
  return boxes;
}

export function registerFloodFill(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');
  const fill = (mode: number): number => { // (dc, x, y, color)
    const hdc = emu.readArg(0), dc = emu.getDC(hdc);
    if (!dc) return 0;
    const at = toDrawing(dc, emu.readArg(1) | 0, emu.readArg(2) | 0), origin = dcOffset(dc), from = toCanvasPoint(dc, at.x, at.y);
    if (dc.clip && !contains(dc.clip, at.x + origin.x, at.y + origin.y)) return 0;
    const boxes = reached(dc, from.x, from.y, deviceColor(dc, emu.readArg(3)), mode);
    if (!boxes) return 0;
    // From the canvas to device coordinates
    const dx = at.x + origin.x - from.x, dy = at.y + origin.y - from.y;
    paintLayers(emu, hdc, dc, brushLayer(emu, dc, boxes.map(([l, t, r, b]) => [l + dx, t + dy, r + dx, b + dy])));
    return 1;
  };
  gdi32.register('FloodFill', 4, () => fill(FLOODFILLBORDER));
  gdi32.register('ExtFloodFill', 5, () => fill(emu.readArg(4) === FLOODFILLSURFACE ? FLOODFILLSURFACE : FLOODFILLBORDER));
}
