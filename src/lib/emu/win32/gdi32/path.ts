import type { Emulator } from '../../emulator';
import { RGN_COPY, ERROR_CAN_NOT_COMPLETE, ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER, PS_GEOMETRIC, TRANSPARENT, WINDING } from '../types';
import { combineBy } from './clip';
import { dcOffset, setClip } from './dc-state';
import { AD_CLOCKWISE, AD_COUNTERCLOCKWISE, figureBuilders, type Add, type PathInfo } from './figures';
import { deviceToLogical, logicalToDevice } from './map-mode';
import { brushLayer, paintLayers, strokeLayers } from './paint-layers';
import { outlinesOf, pathOf, PT_LINETO, PT_MOVETO, trace, widen, type PathPoint, type Point } from './path-shape';
import { DEFAULT_MITER_LIMIT, selectedPen, strokeOf } from './pen-line';
import { EVERYWHERE, polygonShape, type Shape } from './region-shape';
import { needsScaling } from './scaling';
import { cellHeight } from './text-out';
import type { DCInfo, RegionInfo } from './types';

const TEXT_DETAIL = 4, TEXT_MARGIN = 8, HALF_COVERED = 128, ETO_OPAQUE = 2;
const SIZEOF_POINT = 8;

export function registerPath(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { memory } = emu, int = (i: number) => emu.readArg(i) | 0;
  const fail = (error: number, result = 0): number => { emu.lastError = error; return result; };
  const number = new DataView(new ArrayBuffer(4)), float = (i: number) => { number.setUint32(0, emu.readArg(i)); return number.getFloat32(0); };

  // --- What drawing functions add to an open path ---

  const figure = (path: PathInfo, points: Point[]) => {
    points.forEach((point, i) => path.points.push({ ...point, type: i ? PT_LINETO : PT_MOVETO }));
    close(path);
  };
  /** The borders of text, found on a picture of it that is several times as large */
  const text = (handler: (emu: Emulator) => number | undefined, extended: boolean) => (dc: DCInfo, path: PathInfo): number => {
    const hdc = emu.readArg(0), count = emu.readArg(extended ? 6 : 4), line = cellHeight(emu, hdc);
    const x = (dc.textAlign ?? 0) & 1 ? dc.penPosX : int(1), y = (dc.textAlign ?? 0) & 1 ? dc.penPosY : int(2);
    const at = logicalToDevice(dc, x, y), origin = dcOffset(dc), args = Array.from({ length: extended ? 8 : 5 }, (_, i) => emu.readArg(i));
    if (extended) args[3] &= ~ETO_OPAQUE;
    const reach = { x: count * line * 2 + TEXT_MARGIN, y: line * 2 + TEXT_MARGIN }, width = reach.x * 2 * TEXT_DETAIL, height = reach.y * 2 * TEXT_DETAIL;
    const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d')!;
    ctx.setTransform(TEXT_DETAIL, 0, 0, TEXT_DETAIL, (reach.x - at.x + origin.x) * TEXT_DETAIL, (reach.y - at.y + origin.y) * TEXT_DETAIL);
    const kept = { canvas: dc.canvas, ctx: dc.ctx, hwnd: dc.hwnd, bkMode: dc.bkMode, selectedBitmap: dc.selectedBitmap, sharpText: dc.sharpText };
    Object.assign(dc, { canvas, ctx, hwnd: 0, bkMode: TRANSPARENT, selectedBitmap: 0, sharpText: false });
    let result: number | undefined;
    try { result = emu.withArgs(args, () => handler(emu)); } finally { Object.assign(dc, kept); }
    const { data } = ctx.getImageData(0, 0, width, height);
    for (const { points } of trace((px, py) => data[(py * width + px) * 4 + 3] >= HALF_COVERED, width, height, TEXT_DETAIL)) {
      figure(path, points.map(point => ({ x: point.x + at.x - reach.x, y: point.y + at.y - reach.y })));
    }
    return result ?? 0;
  };

  const { figures, close } = figureBuilders(emu), adders: Record<string, Add> = { ...figures };
  for (const [name, extended] of [['TextOutA', false], ['TextOutW', false], ['ExtTextOutA', true], ['ExtTextOutW', true]] as const) {
    adders[name] = text(emu.apiDefs.get(`GDI32.DLL:${name}`)!.handler!, extended);
  }
  for (const [name, add] of Object.entries(adders)) {
    const def = emu.apiDefs.get(`GDI32.DLL:${name}`)!, { handler } = def;
    def.handler = () => {
      const dc = emu.getDC(emu.readArg(0)), result = dc?.path?.open ? add(dc, dc.path) : -1;
      return result < 0 ? handler(emu) : result;
    };
  }

  // --- The path itself ---

  gdi32.register('BeginPath', 1, () => {
    const dc = emu.getDC(emu.readArg(0));
    if (!dc) return fail(ERROR_INVALID_HANDLE);
    dc.path = { open: true, points: [], fresh: true };
    return 1;
  });
  gdi32.register('AbortPath', 1, () => {
    const dc = emu.getDC(emu.readArg(0));
    if (!dc) return fail(ERROR_INVALID_HANDLE);
    dc.path = undefined;
    return 1;
  });
  for (const [name, change] of [['EndPath', (path: PathInfo) => { path.open = false; }], ['CloseFigure', close]] as const) {
    gdi32.register(name, 1, () => {
      const dc = emu.getDC(emu.readArg(0));
      if (!dc) return fail(ERROR_INVALID_HANDLE);
      if (!dc.path?.open) return fail(ERROR_CAN_NOT_COMPLETE);
      change(dc.path);
      return 1;
    });
  }

  /** A function for a finished path, which most of them use up */
  const consume = (name: string, args: number, failure: number, use: (dc: DCInfo, points: PathPoint[], path: PathInfo) => number, keep = false) => gdi32.register(name, args, () => {
    const dc = emu.getDC(emu.readArg(0)), path = dc?.path;
    if (!dc) return fail(ERROR_INVALID_HANDLE, failure);
    if (!path || path.open) return fail(ERROR_CAN_NOT_COMPLETE, failure);
    const result = use(dc, path.points, path);
    if (!keep) dc.path = undefined;
    return result;
  });
  const shapeOfPath = (dc: DCInfo, points: PathPoint[]): Shape => polygonShape(outlinesOf(points).map(outline => outline.points), dc.polyFillMode === WINDING);

  for (const [name, fills, strokes] of [['FillPath', true, false], ['StrokePath', false, true], ['StrokeAndFillPath', true, true]] as const) {
    consume(name, 1, 0, (dc, points) => {
      const layers = [...(fills ? brushLayer(emu, dc, shapeOfPath(dc, points)) : []), ...(strokes ? strokeLayers(emu, dc, outlinesOf(points)) : [])];
      paintLayers(emu, emu.readArg(0), dc, layers);
      return 1;
    });
  }
  consume('PathToRegion', 1, 0, (dc, points) => emu.handles.alloc('region', { shape: shapeOfPath(dc, points) } satisfies RegionInfo));
  consume('SelectClipPath', 2, 0, (dc, points) => {
    const inside = shapeOfPath(dc, points), mode = emu.readArg(1), shape = mode === RGN_COPY ? inside : combineBy(mode, dc.clip ?? EVERYWHERE, inside);
    if (!shape) return fail(ERROR_INVALID_PARAMETER);
    setClip(dc, shape);
    return 1;
  });
  consume('FlattenPath', 1, 0, (dc, points, path) => { path.points = pathOf(outlinesOf(points)); return 1; }, true);
  consume('WidenPath', 1, 0, (dc, points, path) => {
    const pen = selectedPen(emu, dc);
    if (!pen || (!(pen.style & PS_GEOMETRIC) && pen.width <= 1)) return fail(ERROR_CAN_NOT_COMPLETE);
    path.points = pathOf(widen(outlinesOf(points), strokeOf(dc, pen)));
    return 1;
  }, true);
  consume('GetPath', 4, -1, (dc, points) => { // (dc, points, types, room); the coordinates are logical
    const at = emu.readArg(1), types = emu.readArg(2), room = int(3);
    if (!room) return points.length;
    if (room < points.length) return fail(ERROR_INVALID_PARAMETER, -1);
    points.forEach((point, i) => {
      const { x, y } = needsScaling(dc) || dcOffset(dc).x || dcOffset(dc).y ? deviceToLogical(dc, point.x, point.y) : point;
      memory.writeU32(at + i * SIZEOF_POINT, Math.round(x) >>> 0);
      memory.writeU32(at + i * SIZEOF_POINT + 4, Math.round(y) >>> 0);
      memory.writeU8(types + i, point.type);
    });
    return points.length;
  }, true);

  // --- How arcs and corners are drawn ---

  gdi32.register('SetArcDirection', 2, () => {
    const dc = emu.getDC(emu.readArg(0)), direction = emu.readArg(1);
    if (!dc || (direction !== AD_CLOCKWISE && direction !== AD_COUNTERCLOCKWISE)) return fail(ERROR_INVALID_PARAMETER);
    const before = dc.arcDirection ?? AD_COUNTERCLOCKWISE;
    dc.arcDirection = direction;
    return before;
  });
  gdi32.register('GetArcDirection', 1, () => { const dc = emu.getDC(emu.readArg(0)); return dc ? dc.arcDirection ?? AD_COUNTERCLOCKWISE : 0; });
  const writeFloat = (at: number, value: number) => { if (at) { number.setFloat32(0, value); memory.writeU32(at, number.getUint32(0)); } };
  gdi32.register('SetMiterLimit', 3, () => { // (dc, limit, old limit)
    const dc = emu.getDC(emu.readArg(0)), limit = float(1);
    if (!dc || !(limit >= 1)) return fail(ERROR_INVALID_PARAMETER);
    writeFloat(emu.readArg(2), dc.miterLimit ?? DEFAULT_MITER_LIMIT);
    dc.miterLimit = limit;
    return 1;
  });
  gdi32.register('GetMiterLimit', 2, () => {
    const dc = emu.getDC(emu.readArg(0));
    if (!dc) return fail(ERROR_INVALID_HANDLE);
    writeFloat(emu.readArg(1), dc.miterLimit ?? DEFAULT_MITER_LIMIT);
    return 1;
  });
}
