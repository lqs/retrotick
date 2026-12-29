import type { DCInfo } from '../gdi32/types';
import {
  COLOR_3DDKSHADOW, COLOR_3DLIGHT, COLOR_BTNFACE, COLOR_BTNHIGHLIGHT, COLOR_BTNSHADOW, COLOR_BTNTEXT, COLOR_WINDOW,
} from '../types';
import { BF_FLAT, BF_MIDDLE, BF_RECT, BF_SOFT, EDGE_RAISED, EDGE_SUNKEN, drawEdge, sysColorCss, type Rect } from './draw-edge';

type Context = DCInfo['ctx'];
/** Polygons in a unit square */
type Glyph = [number, number][][];

const DFC_CAPTION = 1, DFC_MENU = 2, DFC_SCROLL = 3, DFC_BUTTON = 4;
const DFCS_INACTIVE = 0x0100, DFCS_PUSHED = 0x0200, DFCS_CHECKED = 0x0400, DFCS_FLAT = 0x4000;
const DFCS_KIND = 0x001F;
const DFCS_BUTTONRADIOIMAGE = 0x01, DFCS_BUTTONRADIOMASK = 0x02, DFCS_BUTTONRADIO = 0x04, DFCS_BUTTONPUSH = 0x10;
const DFCS_MENUBULLET = 0x02;
const DFCS_SCROLLSIZEGRIP = 0x08;

const box = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const windowOutline = (x0: number, y0: number, x1: number, y1: number): Glyph =>
  [box(x0, y0, x1, y0 + 0.16), box(x0, y0, x0 + 0.08, y1), box(x1 - 0.08, y0, x1, y1), box(x0, y1 - 0.08, x1, y1)];
const CHECK_MARK: Glyph = [[[0.2, 0.42], [0.42, 0.62], [0.8, 0.22], [0.8, 0.45], [0.42, 0.85], [0.2, 0.65]]];
const ARROW_UP: Glyph = [[[0.5, 0.3], [0.8, 0.62], [0.2, 0.62]]];
const ARROW_DOWN: Glyph = [[[0.2, 0.4], [0.8, 0.4], [0.5, 0.72]]];
const ARROW_LEFT: Glyph = [[[0.62, 0.2], [0.62, 0.8], [0.3, 0.5]]];
const ARROW_RIGHT: Glyph = [[[0.4, 0.2], [0.72, 0.5], [0.4, 0.8]]];

/** By DFCS_CAPTIONCLOSE, -MIN, -MAX, -RESTORE; the help button has a letter */
const CAPTION_GLYPHS: Record<number, Glyph> = {
  0: [[[0.2, 0.2], [0.35, 0.2], [0.8, 0.75], [0.65, 0.75]], [[0.65, 0.2], [0.8, 0.2], [0.35, 0.75], [0.2, 0.75]]],
  1: [box(0.2, 0.65, 0.6, 0.78)],
  2: windowOutline(0.18, 0.15, 0.82, 0.78),
  3: [...windowOutline(0.35, 0.12, 0.82, 0.5), ...windowOutline(0.18, 0.38, 0.65, 0.78)],
};
/** By DFCS_SCROLLUP, -DOWN, -LEFT, -RIGHT, -COMBOBOX */
const SCROLL_GLYPHS: Record<number, Glyph> = { 0: ARROW_UP, 1: ARROW_DOWN, 2: ARROW_LEFT, 3: ARROW_RIGHT, 5: ARROW_DOWN };

/** The largest centred square, which glyphs are drawn in */
function squareIn(r: Rect): { x: number; y: number; size: number } {
  const w = r.right - r.left, h = r.bottom - r.top, size = Math.min(w, h);
  return { x: r.left + ((w - size) >> 1), y: r.top + ((h - size) >> 1), size };
}

function fillGlyph(ctx: Context, r: Rect, glyph: Glyph, color: string, offset = 0): void {
  const { x, y, size } = squareIn(r);
  ctx.fillStyle = color;
  for (const polygon of glyph) {
    ctx.beginPath();
    for (const [px, py] of polygon) ctx.lineTo(x + offset + Math.round(px * size), y + offset + Math.round(py * size));
    ctx.closePath();
    ctx.fill();
  }
}

function drawPush(ctx: Context, r: Rect, state: number): void {
  const edge = state & (DFCS_PUSHED | DFCS_CHECKED | DFCS_FLAT) ? EDGE_SUNKEN : EDGE_RAISED;
  drawEdge(ctx, r, edge, BF_RECT | BF_SOFT | BF_MIDDLE | (state & DFCS_FLAT ? BF_FLAT : 0));
}

/** A push button with a glyph, which is embossed while inactive */
function drawGlyphButton(ctx: Context, r: Rect, state: number, glyph: Glyph | undefined): void {
  drawPush(ctx, r, state & ~DFCS_CHECKED);
  if (!glyph) return;
  const offset = state & DFCS_PUSHED ? 1 : 0;
  if (state & DFCS_INACTIVE) fillGlyph(ctx, r, glyph, sysColorCss(COLOR_BTNHIGHLIGHT), offset + 1);
  fillGlyph(ctx, r, glyph, sysColorCss(state & DFCS_INACTIVE ? COLOR_BTNSHADOW : COLOR_BTNTEXT), offset);
}

function drawCheckBox(ctx: Context, r: Rect, state: number): void {
  const { x, y, size } = squareIn(r);
  const square = { left: x, top: y, right: x + size, bottom: y + size };
  const inner = drawEdge(ctx, square, EDGE_SUNKEN, BF_RECT | (state & DFCS_FLAT ? BF_FLAT : 0));
  ctx.fillStyle = sysColorCss(state & (DFCS_INACTIVE | DFCS_PUSHED) ? COLOR_BTNFACE : COLOR_WINDOW);
  ctx.fillRect(inner.left, inner.top, inner.right - inner.left, inner.bottom - inner.top);
  if (state & DFCS_CHECKED) {
    fillGlyph(ctx, inner, CHECK_MARK, sysColorCss(state & DFCS_INACTIVE ? COLOR_BTNSHADOW : COLOR_BTNTEXT));
  }
}

function drawRadio(ctx: Context, r: Rect, state: number): void {
  const { x, y, size } = squareIn(r);
  const cx = x + size / 2, cy = y + size / 2;
  const disc = (radius: number, color: number, from = 0, to = 2 * Math.PI): void => {
    ctx.fillStyle = sysColorCss(color);
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(0, radius), from, to);
    ctx.fill();
  };
  const LIT_FROM = -Math.PI / 4, LIT_TO = 3 * Math.PI / 4; // the half that faces the bottom right
  disc(size / 2, COLOR_BTNSHADOW);
  disc(size / 2, COLOR_BTNHIGHLIGHT, LIT_FROM, LIT_TO);
  disc(size / 2 - 1, COLOR_3DDKSHADOW);
  disc(size / 2 - 1, COLOR_3DLIGHT, LIT_FROM, LIT_TO);
  disc(size / 2 - 2, state & (DFCS_INACTIVE | DFCS_PUSHED) ? COLOR_BTNFACE : COLOR_WINDOW);
  if (state & DFCS_CHECKED) disc(size / 6, state & DFCS_INACTIVE ? COLOR_BTNSHADOW : COLOR_BTNTEXT);
}

function drawMenuGlyph(ctx: Context, r: Rect, kind: number): void {
  // Drawn as a monochrome mask: black on white
  ctx.fillStyle = '#fff';
  ctx.fillRect(r.left, r.top, r.right - r.left, r.bottom - r.top);
  if (kind & DFCS_MENUBULLET) {
    const { x, y, size } = squareIn(r);
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(x + size / 2, y + size / 2, size / 5, 0, 2 * Math.PI);
    ctx.fill();
  } else {
    fillGlyph(ctx, r, kind ? CHECK_MARK : ARROW_RIGHT, '#000');
  }
}

function drawSizeGrip(ctx: Context, r: Rect): void {
  const { size } = squareIn(r);
  ctx.fillStyle = sysColorCss(COLOR_BTNFACE);
  ctx.fillRect(r.left, r.top, r.right - r.left, r.bottom - r.top);
  for (let d = 1; d < size - 1; d++) {
    if (d % 4 === 0) continue;
    ctx.fillStyle = sysColorCss(d % 4 === 3 ? COLOR_BTNHIGHLIGHT : COLOR_BTNSHADOW);
    for (let i = 0; i <= d; i++) ctx.fillRect(r.right - 1 - i, r.bottom - 1 - (d - i), 1, 1);
  }
}

/** Draw a standard control part; false when there is no such part */
export function drawFrameControl(ctx: Context, r: Rect, type: number, state: number): boolean {
  const kind = state & DFCS_KIND;
  switch (type) {
    case DFC_CAPTION:
      drawGlyphButton(ctx, r, state, CAPTION_GLYPHS[kind]);
      return true;
    case DFC_MENU:
      drawMenuGlyph(ctx, r, kind);
      return true;
    case DFC_SCROLL:
      if (kind & DFCS_SCROLLSIZEGRIP) drawSizeGrip(ctx, r);
      else drawGlyphButton(ctx, r, state, SCROLL_GLYPHS[kind]);
      return true;
    case DFC_BUTTON:
      if (kind & DFCS_BUTTONPUSH) drawPush(ctx, r, state);
      else if (kind & (DFCS_BUTTONRADIO | DFCS_BUTTONRADIOIMAGE | DFCS_BUTTONRADIOMASK)) drawRadio(ctx, r, state);
      else drawCheckBox(ctx, r, state);
      return true;
    default:
      return false;
  }
}
