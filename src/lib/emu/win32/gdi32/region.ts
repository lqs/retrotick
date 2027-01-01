import type { Emulator } from '../../emulator';
import { drawWithRop2 } from '../../gdi-rop2';
import type { Box } from '../../rect-list';
import { ERROR_REGION, NULLREGION, RGN_COPY, SIZEOF_POINT, WINDING } from '../types';
import { brushFill } from './brush-fill';
import { combineBy, kindOf } from './clip';
import {
  bounds, boxShape, combine, contains, inBoth, inFirstOnly, move, polygonShape, roundedShape, sameShape, shapeOf, touches, type Shape,
} from './region-shape';
import type { DCInfo, RegionInfo } from './types';
import { needsScaling, sizeInPixels, toDrawing } from './scaling';

const SIZEOF_RECT = 16, SIZEOF_RGNDATAHEADER = 32, RDH_RECTANGLES = 1;

export function registerRegion(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { memory } = emu;
  const create = (shape: Shape) => emu.handles.alloc('region', { shape } satisfies RegionInfo);
  const region = (arg: number): RegionInfo | null => {
    const found = emu.handles.get<RegionInfo>(emu.readArg(arg));
    return found?.shape ? found : null;
  };
  const numbers = (from: number, count: number) => Array.from({ length: count }, (_, i) => emu.readArg(from + i) | 0);
  const readBox = (at: number) => [0, 4, 8, 12].map(offset => memory.readI32(at + offset)) as Box;
  const writeBox = (at: number, box: Box) => box.forEach((value, i) => memory.writeU32(at + i * 4, value >>> 0));

  gdi32.register('CreateRectRgn', 4, () => { const [l, t, r, b] = numbers(0, 4); return create(boxShape(l, t, r, b)); });
  gdi32.register('CreateRectRgnIndirect', 1, () => (emu.readArg(0) ? create(boxShape(...readBox(emu.readArg(0)))) : 0));
  const ellipse = ([l, t, r, b]: number[]) => create(roundedShape(l, t, r, b, r - l, b - t));
  gdi32.register('CreateEllipticRgn', 4, () => ellipse(numbers(0, 4)));
  gdi32.register('CreateEllipticRgnIndirect', 1, () => (emu.readArg(0) ? ellipse(readBox(emu.readArg(0))) : 0));
  gdi32.register('CreateRoundRectRgn', 6, () => { const [l, t, r, b, w, h] = numbers(0, 6); return create(roundedShape(l, t, r, b, w, h)); });

  const polygons = (points: number, counts: number[], mode: number) => {
    let at = points;
    return create(polygonShape(counts.map(count => Array.from({ length: count }, () => {
      const point = { x: memory.readI32(at), y: memory.readI32(at + 4) };
      at += SIZEOF_POINT;
      return point;
    })), mode === WINDING));
  };
  gdi32.register('CreatePolygonRgn', 3, () => polygons(emu.readArg(0), [emu.readArg(1)], emu.readArg(2)));
  gdi32.register('CreatePolyPolygonRgn', 4, () =>
    polygons(emu.readArg(0), Array.from({ length: emu.readArg(2) }, (_, i) => memory.readU32(emu.readArg(1) + i * 4)), emu.readArg(3)));

  gdi32.register('SetRectRgn', 5, () => {
    const target = region(0), [l, t, r, b] = numbers(1, 4);
    if (target) target.shape = boxShape(l, t, r, b);
    return target ? 1 : 0;
  });
  gdi32.register('CombineRgn', 4, () => { // (target, first, second, mode)
    const target = region(0), first = region(1), second = region(2), mode = emu.readArg(3);
    const shape = target && first && (second || mode === RGN_COPY) ? combineBy(mode, first.shape, second?.shape ?? []) : null;
    if (!target || !shape) return ERROR_REGION;
    target.shape = shape;
    return kindOf(shape);
  });
  gdi32.register('OffsetRgn', 3, () => {
    const target = region(0);
    if (!target) return ERROR_REGION;
    target.shape = move(target.shape, emu.readArg(1) | 0, emu.readArg(2) | 0);
    return kindOf(target.shape);
  });
  gdi32.register('EqualRgn', 2, () => {
    const a = region(0), b = region(1);
    return a && b && sameShape(a.shape, b.shape) ? 1 : 0;
  });
  gdi32.register('PtInRegion', 3, () => (contains(region(0)?.shape ?? [], emu.readArg(1) | 0, emu.readArg(2) | 0) ? 1 : 0));
  gdi32.register('RectInRegion', 2, () => (emu.readArg(1) && touches(region(0)?.shape ?? [], readBox(emu.readArg(1))) ? 1 : 0));
  gdi32.register('GetRgnBox', 2, () => {
    const found = region(0), at = emu.readArg(1);
    if (!found || !at) return ERROR_REGION;
    writeBox(at, bounds(found.shape));
    return kindOf(found.shape);
  });

  gdi32.register('GetRegionData', 3, () => { // (region, size, data)
    const found = region(0), at = emu.readArg(2);
    if (!found) return 0;
    const bytes = found.shape.length * SIZEOF_RECT, size = SIZEOF_RGNDATAHEADER + bytes;
    if (!at) return size;
    if (emu.readArg(1) < size) return 0;
    [SIZEOF_RGNDATAHEADER, RDH_RECTANGLES, found.shape.length, bytes].forEach((value, i) => memory.writeU32(at + i * 4, value));
    writeBox(at + 16, bounds(found.shape));
    found.shape.forEach((box, i) => writeBox(at + SIZEOF_RGNDATAHEADER + i * SIZEOF_RECT, box));
    return size;
  });
  gdi32.register('ExtCreateRegion', 3, () => { // (transform, size, data)
    const transform = emu.readArg(0), at = emu.readArg(2);
    if (!at) return 0;
    const float = new DataView(new ArrayBuffer(4));
    const readFloat = (from: number) => { float.setUint32(0, memory.readU32(from)); return float.getFloat32(0); };
    const [m11, m12, m21, m22, dx, dy] = transform ? [0, 1, 2, 3, 4, 5].map(i => readFloat(transform + i * 4)) : [1, 0, 0, 1, 0, 0];
    if (m12 || m21) return 0; // turned: not possible with boxes
    const boxes = Array.from({ length: memory.readU32(at + 8) }, (_, i) => readBox(at + memory.readU32(at) + i * SIZEOF_RECT));
    return create(shapeOf(boxes.flatMap(([l, t, r, b]) =>
      boxShape(Math.round(l * m11 + dx), Math.round(t * m22 + dy), Math.round(r * m11 + dx), Math.round(b * m22 + dy)))));
  });

  /** A region where it is drawn: the coordinates are logical units */
  const drawn = (dc: DCInfo | null, shape: Shape | undefined): Shape | undefined => (!dc || !shape || !needsScaling(dc) ? shape : shapeOf(shape.flatMap(([l, t, r, b]) => {
    const from = toDrawing(dc, l, t), to = toDrawing(dc, r, b);
    return boxShape(from.x, from.y, to.x, to.y);
  })));
  const fill = (dc: DCInfo | null, shape: Shape | undefined, hBrush: number): number => {
    const brush = emu.getBrush(hBrush);
    if (!dc || !shape) return 0;
    if (!brush || brush.isNull) return 1;
    if (kindOf(shape) === NULLREGION) return 1;
    const [left, top, right, bottom] = bounds(shape);
    drawWithRop2(dc, dc.rop2, () => {
      dc.ctx.fillStyle = brushFill(dc, brush);
      for (const [l, t, r, b] of shape) dc.ctx.fillRect(l, t, r - l, b - t);
    }, { left, top, right, bottom });
    emu.syncDCToCanvas(emu.readArg(0));
    return 1;
  };
  gdi32.register('PaintRgn', 2, () => { const dc = emu.getDC(emu.readArg(0)); return fill(dc, drawn(dc, region(1)?.shape), dc?.selectedBrush ?? 0); });
  gdi32.register('FillRgn', 3, () => { const dc = emu.getDC(emu.readArg(0)); return fill(dc, drawn(dc, region(1)?.shape), emu.readArg(2)); });
  gdi32.register('FrameRgn', 5, () => { // (dc, region, brush, width, height)
    const dc = emu.getDC(emu.readArg(0)), shape = drawn(dc, region(1)?.shape);
    if (!dc) return 0;
    const { x: w, y: h } = sizeInPixels(dc, emu.readArg(3) | 0, emu.readArg(4) | 0);
    const inner = shape && [[w, 0], [-w, 0], [0, h], [0, -h]].reduce((left, [x, y]) => combine(left, move(shape, x, y), inBoth), shape);
    return fill(dc, shape && inner && combine(shape, inner, inFirstOnly), emu.readArg(2));
  });
  gdi32.register('InvertRgn', 2, () => {
    const dc = emu.getDC(emu.readArg(0)), shape = drawn(dc, region(1)?.shape);
    if (!dc || !shape || kindOf(shape) === NULLREGION) return dc && shape ? 1 : 0;
    const { ctx } = dc, before = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'difference';
    ctx.fillStyle = '#fff';
    for (const [l, t, r, b] of shape) ctx.fillRect(l, t, r - l, b - t);
    ctx.globalCompositeOperation = before;
    emu.syncDCToCanvas(emu.readArg(0));
    return 1;
  });
}
