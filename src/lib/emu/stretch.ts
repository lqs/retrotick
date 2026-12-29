import type { DCInfo } from './win32/gdi32/types';
import { drawWithRop2, rectBounds, sourceRop3ToRop2, R2_COPYPEN } from './gdi-rop2';

/** A rectangle for StretchBlt, whose width or height is negative when it runs left or up from x, y */
export interface StretchArea { x: number; y: number; width: number; height: number }

/** First pixel and size along one axis: a negative extent starts with the pixel at `start` itself */
const span = (start: number, extent: number): [number, number] => (extent < 0 ? [start + extent + 1, -extent] : [start, extent]);

/** Copy part of `image` to a DC, stretched and, where only one of the two extents is negative, mirrored */
export function stretchBlt(dc: DCInfo, to: StretchArea, image: OffscreenCanvas | HTMLCanvasElement, from: StretchArea, rop3: number): void {
  if (!to.width || !to.height || !from.width || !from.height) return;
  const [sx, sw] = span(from.x, from.width), [sy, sh] = span(from.y, from.height);
  const [x, w] = span(to.x, to.width), [y, h] = span(to.y, to.height);
  const flipX = to.width < 0 !== from.width < 0, flipY = to.height < 0 !== from.height < 0;
  drawWithRop2(dc, sourceRop3ToRop2(rop3) || R2_COPYPEN, () => {
    const { ctx } = dc;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.translate(flipX ? x + w : x, flipY ? y + h : y);
    ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, w, h);
    ctx.restore();
  }, rectBounds(x, y, w, h));
}
