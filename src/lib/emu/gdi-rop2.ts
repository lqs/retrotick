import type { DCInfo } from './win32/gdi32/types';

// Binary raster operations (SetROP2): combine what a pen/brush draws with the
// pixels already on the surface.

export const R2_BLACK = 1;
export const R2_NOTMERGEPEN = 2;
export const R2_MASKNOTPEN = 3;
export const R2_NOTCOPYPEN = 4;
export const R2_MASKPENNOT = 5;
export const R2_NOT = 6;
export const R2_XORPEN = 7;
export const R2_NOTMASKPEN = 8;
export const R2_MASKPEN = 9;
export const R2_NOTXORPEN = 10;
export const R2_NOP = 11;
export const R2_MERGENOTPEN = 12;
export const R2_COPYPEN = 13;
export const R2_MERGEPENNOT = 14;
export const R2_MERGEPEN = 15;
export const R2_WHITE = 16;

/** Combine one 8-bit channel: p = pen/brush, d = destination */
export function applyRop2(rop2: number, p: number, d: number): number {
  switch (rop2) {
    case R2_BLACK:       return 0;
    case R2_NOTMERGEPEN: return ~(d | p) & 0xFF;
    case R2_MASKNOTPEN:  return d & ~p & 0xFF;
    case R2_NOTCOPYPEN:  return ~p & 0xFF;
    case R2_MASKPENNOT:  return p & ~d & 0xFF;
    case R2_NOT:         return ~d & 0xFF;
    case R2_XORPEN:      return d ^ p;
    case R2_NOTMASKPEN:  return ~(d & p) & 0xFF;
    case R2_MASKPEN:     return d & p;
    case R2_NOTXORPEN:   return ~(d ^ p) & 0xFF;
    case R2_NOP:         return d;
    case R2_MERGENOTPEN: return (d | ~p) & 0xFF;
    case R2_MERGEPENNOT: return (p | ~d) & 0xFF;
    case R2_MERGEPEN:    return d | p;
    case R2_WHITE:       return 0xFF;
    default:             return p;
  }
}

/**
 * ROP2 equivalent of a ternary raster op that ignores the source (PatBlt codes such
 * as PATINVERT or DSTINVERT), or 0 if the operation does involve the source.
 */
export function rop3ToRop2(rop3: number): number {
  const code = (rop3 >>> 16) & 0xFF;
  // Without source dependence, bits 0-1 equal bits 2-3 within each nibble
  const hi = code >> 6, lo = (code >> 2) & 3;
  return code === (hi * 5 << 4 | lo * 5) ? hi * 4 + lo + 1 : 0;
}

/**
 * ROP2 equivalent, with the source bitmap in the pen's role, of a ternary raster op
 * that ignores the brush (BitBlt codes such as SRCAND or MERGEPAINT), or 0 if the
 * operation does involve the brush.
 */
export function sourceRop3ToRop2(rop3: number): number {
  const code = (rop3 >>> 16) & 0xFF;
  return (code >> 4) === (code & 0xF) ? (code & 0xF) + 1 : 0;
}

export interface Rop2Bounds { left: number; top: number; right: number; bottom: number }

/** Bounds of a blt rectangle, whose width/height may be negative */
export const rectBounds = (x: number, y: number, w: number, h: number): Rop2Bounds => ({
  left: Math.min(x, x + w), top: Math.min(y, y + h), right: Math.max(x, x + w), bottom: Math.max(y, y + h),
});

/**
 * Run `draw` so that everything it paints on `dc.ctx` is combined with the surface
 * using `rop2`. The drawing goes to a scratch layer first, so each covered pixel is
 * combined exactly once. `bounds` (logical, optional) limits the area processed.
 */
export function drawWithRop2(dc: DCInfo, rop2: number, draw: () => void, bounds?: Rop2Bounds): void {
  if (rop2 === R2_COPYPEN) { draw(); return; }

  const target = dc.ctx;
  const tf = target.getTransform();
  let x = 0, y = 0, right = dc.canvas.width, bottom = dc.canvas.height;
  if (bounds) {
    x = Math.max(x, Math.floor(tf.e + bounds.left * tf.a));
    y = Math.max(y, Math.floor(tf.f + bounds.top * tf.d));
    right = Math.min(right, Math.ceil(tf.e + bounds.right * tf.a));
    bottom = Math.min(bottom, Math.ceil(tf.f + bounds.bottom * tf.d));
  }
  const w = Math.max(1, right - x), h = Math.max(1, bottom - y);

  const layer = new OffscreenCanvas(w, h);
  const layerCtx = layer.getContext('2d', { willReadFrequently: true })!;
  layerCtx.setTransform(tf.a, tf.b, tf.c, tf.d, tf.e - x, tf.f - y);
  layerCtx.imageSmoothingEnabled = target.imageSmoothingEnabled;
  dc.ctx = layerCtx;
  try { draw(); } finally { dc.ctx = target; }

  const src = layerCtx.getImageData(0, 0, w, h);
  const dst = target.getImageData(x, y, w, h).data;
  const px = src.data;
  for (let i = 0; i < px.length; i += 4) {
    // GDI has no anti-aliasing: a pixel is either covered or not
    if (px[i + 3] < 128) { px[i + 3] = 0; continue; }
    px[i] = applyRop2(rop2, px[i], dst[i]);
    px[i + 1] = applyRop2(rop2, px[i + 1], dst[i + 1]);
    px[i + 2] = applyRop2(rop2, px[i + 2], dst[i + 2]);
    px[i + 3] = 255;
  }
  layerCtx.putImageData(src, 0, 0);
  // drawImage (unlike putImageData) honors the target's clip region
  target.save();
  target.setTransform(1, 0, 0, 1, 0, 0);
  target.drawImage(layer, x, y);
  target.restore();
}
