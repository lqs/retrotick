import type { Emulator } from '../../emulator';
import type { Box } from '../../rect-list';
import { PS_GEOMETRIC } from '../types';
import { STOCK_BASE } from './_helpers';
import { CAP_ROUND, JOIN_ROUND, widen, type Outline, type Point, type Stroke } from './path-shape';
import { polygonShape } from './region-shape';
import { scaleOf } from './scaling';
import type { DCInfo, PenInfo } from './types';

export const DEFAULT_MITER_LIMIT = 10, PEN_STYLE = 0xF;
const CAP_SHIFT = 8, JOIN_SHIFT = 12;
const PS_DASH = 1, PS_DOT = 2, PS_DASHDOT = 3, PS_DASHDOTDOT = 4, PS_USERSTYLE = 7, PS_ALTERNATE = 8;

/** Lengths of lines and gaps in turn: pixels of thin pens, widths of wide ones */
const THIN_DASHES: Record<number, number[]> = { [PS_DASH]: [18, 6], [PS_DOT]: [3, 3], [PS_DASHDOT]: [9, 6, 3, 6], [PS_DASHDOTDOT]: [9, 3, 3, 3, 3, 3], [PS_ALTERNATE]: [1, 1] };
const WIDE_DASHES: Record<number, number[]> = { [PS_DASH]: [3, 1], [PS_DOT]: [1, 1], [PS_DASHDOT]: [3, 1, 1, 1], [PS_DASHDOTDOT]: [3, 1, 1, 1, 1, 1] };

/** The selected pen with its width in pixels. Cosmetic pens, as those of width 0, are never scaled. */
export function selectedPen(emu: Emulator, dc: DCInfo): PenInfo | null {
  const pen = emu.getPen(dc.selectedPen);
  if (!pen || pen.cosmetic || dc.selectedPen >= STOCK_BASE) return pen;
  const scale = Math.abs(scaleOf(dc).x);
  return scale === 1 ? pen : { ...pen, width: Math.round(pen.width * scale), dashes: pen.dashes?.map(length => length * scale) };
}

/** Ends and corners of the lines of a pen */
export const strokeOf = (dc: DCInfo, pen: PenInfo): Stroke => ({
  width: Math.max(1, pen.width), cap: pen.style >> CAP_SHIFT & PEN_STYLE, join: pen.style >> JOIN_SHIFT & PEN_STYLE, miterLimit: dc.miterLimit ?? DEFAULT_MITER_LIMIT,
});

/** Lines and gaps of a pen in pixels, null for one without gaps. Wide pens have them only when ExtCreatePen made them. */
export function dashesOf(pen: PenInfo): number[] | null {
  const kind = pen.style & PEN_STYLE, wide = pen.width > 1;
  if (kind === PS_USERSTYLE) return pen.dashes?.some(length => length > 0) ? pen.dashes.length & 1 ? [...pen.dashes, ...pen.dashes] : pen.dashes : null;
  if (!wide) return THIN_DASHES[kind] ?? null;
  return pen.style & PS_GEOMETRIC ? WIDE_DASHES[kind]?.map(length => length * pen.width) ?? null : null;
}

/** Calls `visit` for the pixels of a line, both ends included */
function forEachPixel({ x: x0, y: y0 }: Point, { x: x1, y: y1 }: Point, visit: (x: number, y: number) => void): void {
  const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx - dy, x = x0, y = y0;
  while (true) {
    visit(x, y);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
  }
}

/** Pixels put together to boxes, as long as each one continues the one before */
class Runs {
  readonly boxes: Box[] = [];
  private last: Box | null = null;
  add(x: number, y: number): void {
    const { last } = this;
    if (last && last[3] - last[1] === 1 && y === last[1] && (x === last[2] || x === last[0] - 1)) {
      if (x === last[2]) last[2]++; else last[0]--;
    } else if (last && last[2] - last[0] === 1 && x === last[0] && (y === last[3] || y === last[1] - 1)) {
      if (y === last[3]) last[3]++; else last[1]--;
    } else this.boxes.push(this.last = [x, y, x + 1, y + 1]);
  }
}

const whole = ({ x, y }: Point): Point => ({ x: Math.round(x), y: Math.round(y) });

/** The pixels of an outline one after another. Without an end of its own an outline stops before its last point. */
function pixelsOf({ points, closed, curved }: Outline): Point[] {
  const corners = points.map(whole), pixels: Point[] = [];
  if (closed) corners.push(corners[0]);
  for (let i = 1; i < corners.length; i++) {
    forEachPixel(corners[i - 1], corners[i], (x, y) => pixels.push({ x, y }));
    pixels.pop(); // where the next line starts
  }
  if (!curved) return pixels;
  // Short lines in place of a curve make steps that the curve does not have
  const kept: Point[] = [];
  pixels.forEach((pixel, i) => {
    const before = kept[kept.length - 1], after = pixels[i + 1];
    if (before && after && Math.abs(before.x - after.x) <= 1 && Math.abs(before.y - after.y) <= 1) return;
    kept.push(pixel);
  });
  return kept;
}

/** Lines one pixel wide, and the gaps in them */
function thinLines(outlines: Outline[], dashes: number[] | null): { drawn: Box[]; gaps: Box[] } {
  const drawn = new Runs(), gaps = new Runs();
  for (const outline of outlines) {
    let part = 0, used = 0;
    for (const { x, y } of pixelsOf(outline)) {
      (part & 1 ? gaps : drawn).add(x, y);
      if (dashes && ++used >= dashes[part]) { used = 0; part = (part + 1) % dashes.length; }
    }
  }
  return { drawn: drawn.boxes, gaps: gaps.boxes };
}

/** The area a disc covers on its way along a line: one run of pixels in each row */
function discLine(from: Point, to: Point, width: number): Box[] {
  const radius = width / 2, first = -(width >> 1);
  const disc = Array.from({ length: width }, (_, row) => {
    const half = Math.sqrt(radius * radius - (row + 0.5 - radius) ** 2);
    return [Math.ceil(radius - half - 0.5), Math.floor(radius + half - 0.5)];
  });
  const rows = new Map<number, [number, number]>();
  forEachPixel(from, to, (x, y) => disc.forEach(([left, right], row) => {
    const run = rows.get(y + first + row);
    if (!run) rows.set(y + first + row, [x + first + left, x + first + right]);
    else {
      run[0] = Math.min(run[0], x + first + left);
      run[1] = Math.max(run[1], x + first + right);
    }
  }));
  return Array.from(rows, ([y, [left, right]]) => [left, y, right + 1, y + 1]);
}

/** Cuts outlines into the parts that a pen with gaps draws */
function cut(outlines: Outline[], dashes: number[]): Outline[] {
  const parts: Outline[] = [];
  for (const { points, closed, curved } of outlines) {
    const line = closed ? [...points, points[0]] : points;
    let part = 0, left = dashes[0], current: Point[] = [line[0]];
    const end = () => { if (!(part & 1) && current.length > 1) parts.push({ points: current, closed: false, curved }); };
    for (let i = 1; i < line.length; i++) {
      let from = line[i - 1], rest = Math.hypot(line[i].x - from.x, line[i].y - from.y);
      while (rest > left) {
        from = { x: from.x + (line[i].x - from.x) * left / rest, y: from.y + (line[i].y - from.y) * left / rest };
        current.push(from);
        end();
        rest -= left;
        part = (part + 1) % dashes.length;
        left = Math.max(dashes[part], 1e-3);
        current = [from];
      }
      left -= rest;
      current.push(line[i]);
    }
    end();
  }
  return parts;
}

/** What a pen covers on its way along lines; nothing of it is smoothed */
export function strokeBoxes(dc: DCInfo, pen: PenInfo, outlines: Outline[]): { drawn: Box[]; gaps: Box[] } {
  const dashes = dashesOf(pen), { width } = pen;
  if (width <= 1) return thinLines(outlines, dashes);
  const lines = dashes ? cut(outlines, dashes) : outlines, stroke = strokeOf(dc, pen), round = stroke.join === JOIN_ROUND && stroke.cap === CAP_ROUND;
  const drawn: Box[] = [], others: Outline[] = [];
  for (const outline of lines) {
    if (!round || outline.curved || dashes) { others.push(outline); continue; }
    const corners = outline.points.map(whole);
    if (outline.closed || corners.length === 1) corners.push(corners[0]);
    for (let i = 1; i < corners.length; i++) drawn.push(...discLine(corners[i - 1], corners[i], width));
  }
  // The middle of a pen with an even width lies between two pixels
  const off = width & 1 ? 0 : 0.5;
  const moved = off ? others.map(outline => ({ ...outline, points: outline.points.map(({ x, y }) => ({ x: x - off, y: y - off })) })) : others;
  if (moved.length) drawn.push(...polygonShape(widen(moved, stroke).map(({ points }) => points), true));
  return { drawn, gaps: [] };
}
