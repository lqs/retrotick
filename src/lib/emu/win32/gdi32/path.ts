import type { Emulator } from '../../emulator';
import { cellHeight } from './text-out';
import { drawWithRop2 } from '../../gdi-rop2';
import { RGN_COPY, ERROR_CAN_NOT_COMPLETE, ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER, PS_GEOMETRIC, PS_NULL, TRANSPARENT, WINDING } from '../types';
import { brushFill } from './brush-fill';
import { combineBy } from './clip';
import { dcOffset, setClip } from './dc-state';
import { deviceToLogical, logicalToDevice } from './map-mode';
import { drawingColor } from './monochrome';
import {
  arcCurves, ellipseAngle, kindOfPoint, outlinesOf, pathOf, PT_BEZIERTO, PT_CLOSEFIGURE, PT_LINETO, PT_MOVETO, sweepBetween, trace, widen,
  type PathPoint, type Point, type Stroke,
} from './path-shape';
import { penLine, selectedPen } from './pen-line';
import { EVERYWHERE, polygonShape, type Shape } from './region-shape';
import { needsScaling, scaleOf } from './scaling';
import type { DCInfo, PenInfo, RegionInfo } from './types';

/** The path of a DC: `open` between BeginPath and EndPath, where drawing functions add to it */
export interface PathInfo {
  open: boolean;
  points: PathPoint[];
  /** The next line begins a figure at the current position */
  fresh: boolean;
}

export const AD_COUNTERCLOCKWISE = 1, AD_CLOCKWISE = 2, DEFAULT_MITER_LIMIT = 10;
const CAP_SHIFT = 8, JOIN_SHIFT = 12, STYLE_PART = 0xF;
const TEXT_DETAIL = 4, TEXT_MARGIN = 8, HALF_COVERED = 128, ETO_OPAQUE = 2;
const SIZEOF_POINT = 8;

/** Ends and corners of the lines of a pen */
export const strokeOf = (dc: DCInfo, pen: PenInfo): Stroke => ({
  width: Math.max(1, pen.width), cap: pen.style >> CAP_SHIFT & STYLE_PART, join: pen.style >> JOIN_SHIFT & STYLE_PART, miterLimit: dc.miterLimit ?? DEFAULT_MITER_LIMIT,
});

export function registerPath(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { memory } = emu, int = (i: number) => emu.readArg(i) | 0;
  const fail = (error: number, result = 0): number => { emu.lastError = error; return result; };
  const number = new DataView(new ArrayBuffer(4)), float = (i: number) => { number.setUint32(0, emu.readArg(i)); return number.getFloat32(0); };
  const readPoints = (at: number, count: number): Point[] => Array.from({ length: Math.max(0, count) }, (_, i) =>
    ({ x: memory.readI32(at + i * SIZEOF_POINT), y: memory.readI32(at + i * SIZEOF_POINT + 4) }));

  // --- What drawing functions add to an open path ---

  const push = (path: PathInfo, points: Point[], type: number) => path.points.push(...points.map(point => ({ x: point.x, y: point.y, type })));
  const close = (path: PathInfo) => {
    const last = path.points[path.points.length - 1];
    if (last && kindOfPoint(last) !== PT_MOVETO) last.type |= PT_CLOSEFIGURE;
    path.fresh = true;
  };
  const device = (dc: DCInfo, points: Point[]) => points.map(({ x, y }) => logicalToDevice(dc, x, y));
  /** Goes on from the current position, which becomes the last of the points */
  const goOn = (dc: DCInfo, path: PathInfo, points: Point[], type: number) => {
    if (path.fresh) push(path, device(dc, [{ x: dc.penPosX, y: dc.penPosY }]), PT_MOVETO);
    path.fresh = false;
    push(path, device(dc, points), type);
    const last = points[points.length - 1];
    if (last) { dc.penPosX = last.x; dc.penPosY = last.y; }
  };
  /** A figure of its own, which leaves the current position alone */
  const figure = (path: PathInfo, [first, ...rest]: Point[], type: number, closed: boolean) => {
    push(path, [first], PT_MOVETO);
    push(path, rest, type);
    if (closed) close(path);
    path.fresh = true;
  };
  const clockwise = (dc: DCInfo) => dc.arcDirection === AD_CLOCKWISE;
  /** The box of a figure in pixels, without the right and the bottom edge */
  const box = (dc: DCInfo): [number, number, number, number] => {
    const [a, b] = device(dc, [{ x: int(1), y: int(2) }, { x: int(3), y: int(4) }]);
    return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x) - 1, Math.max(a.y, b.y) - 1];
  };
  const arc = (dc: DCInfo): { center: Point; curves: Point[] } => {
    const [left, top, right, bottom] = box(dc), cx = (left + right) / 2, cy = (top + bottom) / 2, rx = (right - left) / 2, ry = (bottom - top) / 2;
    const [from, to] = device(dc, [{ x: int(5), y: int(6) }, { x: int(7), y: int(8) }]).map(({ x, y }) => ellipseAngle(cx, cy, rx, ry, x, y));
    return { center: { x: cx, y: cy }, curves: arcCurves(cx, cy, rx, ry, from, sweepBetween(from, to, clockwise(dc))) };
  };
  const corners = (dc: DCInfo, points: Point[]) => (clockwise(dc) ? [points[0], ...points.slice(1).reverse()] : points);
  const lineTo = (path: PathInfo, { x, y }: Point, dc: DCInfo) => {
    if (path.fresh) push(path, device(dc, [{ x: dc.penPosX, y: dc.penPosY }]), PT_MOVETO);
    path.fresh = false;
    push(path, [{ x, y }], PT_LINETO);
  };
  const groups = (closed: boolean) => (dc: DCInfo, path: PathInfo) => {
    for (let i = 0, at = emu.readArg(1); i < emu.readArg(3); i++) {
      const count = memory.readU32(emu.readArg(2) + i * 4);
      if (count < 2) return fail(ERROR_INVALID_PARAMETER);
      figure(path, device(dc, readPoints(at, count)), PT_LINETO, closed);
      at += count * SIZEOF_POINT;
    }
    return 1;
  };

  /** A closed rectangle with round corners of the given size */
  const roundRect = (dc: DCInfo, path: PathInfo) => {
    const [left, top, right, bottom] = box(dc), scale = scaleOf(dc);
    const rx = Math.min(Math.abs(int(5) * scale.x), right - left) / 2, ry = Math.min(Math.abs(int(6) * scale.y), bottom - top) / 2;
    const quarter = Math.PI / 2, parts = [[right - rx, top + ry, 0], [left + rx, top + ry, -quarter], [left + rx, bottom - ry, -2 * quarter], [right - rx, bottom - ry, -3 * quarter]];
    if (clockwise(dc)) parts.reverse();
    parts.forEach(([cx, cy, angle], i) => {
      const curves = clockwise(dc) ? arcCurves(cx, cy, rx, ry, angle - quarter, quarter) : arcCurves(cx, cy, rx, ry, angle, -quarter);
      push(path, [curves[0]], i ? PT_LINETO : PT_MOVETO);
      push(path, curves.slice(1), PT_BEZIERTO);
    });
    close(path);
    return 1;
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
      figure(path, points.map(point => ({ x: point.x + at.x - reach.x, y: point.y + at.y - reach.y })), PT_LINETO, true);
    }
    return result ?? 0;
  };

  type Add = (dc: DCInfo, path: PathInfo) => number;
  const adders: Record<string, Add> = {
    MoveToEx: (dc, path) => { path.fresh = true; return -1; },
    LineTo: (dc, path) => { goOn(dc, path, [{ x: int(1), y: int(2) }], PT_LINETO); return 1; },
    PolylineTo: (dc, path) => { goOn(dc, path, readPoints(emu.readArg(1), int(2)), PT_LINETO); return 1; },
    PolyBezierTo: (dc, path) => {
      if (int(2) < 3 || int(2) % 3) return fail(ERROR_INVALID_PARAMETER);
      goOn(dc, path, readPoints(emu.readArg(1), int(2)), PT_BEZIERTO);
      return 1;
    },
    Polyline: (dc, path) => (int(2) < 2 ? fail(ERROR_INVALID_PARAMETER) : (figure(path, device(dc, readPoints(emu.readArg(1), int(2))), PT_LINETO, false), 1)),
    Polygon: (dc, path) => (int(2) < 2 ? fail(ERROR_INVALID_PARAMETER) : (figure(path, device(dc, readPoints(emu.readArg(1), int(2))), PT_LINETO, true), 1)),
    PolyBezier: (dc, path) => (int(2) < 4 || int(2) % 3 !== 1 ? fail(ERROR_INVALID_PARAMETER) : (figure(path, device(dc, readPoints(emu.readArg(1), int(2))), PT_BEZIERTO, false), 1)),
    PolyPolyline: groups(false),
    PolyPolygon: groups(true),
    PolyDraw: (dc, path) => {
      const points = readPoints(emu.readArg(1), int(3)), types = points.map((_, i) => memory.readU8(emu.readArg(2) + i));
      for (let i = 0; i < points.length; i++) {
        const kind = types[i] & ~PT_CLOSEFIGURE;
        if (kind === PT_MOVETO) { path.fresh = true; dc.penPosX = points[i].x; dc.penPosY = points[i].y; continue; }
        const size = kind === PT_BEZIERTO ? 3 : 1;
        if ((kind !== PT_LINETO && kind !== PT_BEZIERTO) || i + size > points.length) return fail(ERROR_INVALID_PARAMETER);
        goOn(dc, path, points.slice(i, i + size), kind);
        i += size - 1;
        if (types[i] & PT_CLOSEFIGURE) close(path);
      }
      return 1;
    },
    Rectangle: (dc, path) => {
      const [left, top, right, bottom] = box(dc);
      figure(path, corners(dc, [{ x: right, y: top }, { x: left, y: top }, { x: left, y: bottom }, { x: right, y: bottom }]), PT_LINETO, true);
      return 1;
    },
    RoundRect: roundRect,
    Ellipse: (dc, path) => {
      const [left, top, right, bottom] = box(dc), turn = clockwise(dc) ? 2 * Math.PI : -2 * Math.PI;
      figure(path, arcCurves((left + right) / 2, (top + bottom) / 2, (right - left) / 2, (bottom - top) / 2, 0, turn), PT_BEZIERTO, true);
      return 1;
    },
    Arc: (dc, path) => { figure(path, arc(dc).curves, PT_BEZIERTO, false); return 1; },
    Chord: (dc, path) => { figure(path, arc(dc).curves, PT_BEZIERTO, true); return 1; },
    Pie: (dc, path) => {
      const { center, curves: [first, ...rest] } = arc(dc);
      push(path, [center], PT_MOVETO);
      push(path, [first], PT_LINETO);
      push(path, rest, PT_BEZIERTO);
      close(path);
      return 1;
    },
    ArcTo: (dc, path) => {
      const [first, ...rest] = arc(dc).curves, end = rest[rest.length - 1], at = deviceToLogical(dc, end.x, end.y);
      lineTo(path, first, dc);
      push(path, rest, PT_BEZIERTO);
      [dc.penPosX, dc.penPosY] = [at.x, at.y];
      return 1;
    },
    AngleArc: (dc, path) => {
      const center = logicalToDevice(dc, int(1), int(2)), scale = scaleOf(dc), radius = emu.readArg(3), flip = Math.sign(scale.x * scale.y) || 1;
      const start = -float(4) * Math.PI / 180, sweep = -float(5) * Math.PI / 180;
      const [first, ...rest] = arcCurves(center.x, center.y, radius * Math.abs(scale.x), radius * Math.abs(scale.y), start * flip, sweep * flip);
      const end = rest[rest.length - 1], at = deviceToLogical(dc, end.x, end.y);
      lineTo(path, first, dc);
      push(path, rest, PT_BEZIERTO);
      [dc.penPosX, dc.penPosY] = [at.x, at.y];
      return 1;
    },
  };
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

  /** Device coordinates on the moved canvas */
  const placed = (dc: DCInfo, points: PathPoint[]) => {
    const { x, y } = dcOffset(dc);
    return outlinesOf(points).map(({ points: line, closed }) => ({ closed, points: line.map(point => ({ x: point.x - x, y: point.y - y })) }));
  };
  const fillPath = (dc: DCInfo, points: PathPoint[]) => {
    const brush = emu.getBrush(dc.selectedBrush), { ctx } = dc;
    if (!brush || brush.isNull) return;
    ctx.fillStyle = brushFill(dc, brush);
    const { x, y } = dcOffset(dc);
    for (const [l, t, r, b] of shapeOfPath(dc, points)) ctx.fillRect(l - x, t - y, r - l, b - t);
  };
  const strokePath = (dc: DCInfo, points: PathPoint[]) => {
    const pen = selectedPen(emu, dc), { ctx } = dc;
    if (!pen || (pen.style & STYLE_PART) === PS_NULL) return;
    ctx.fillStyle = drawingColor(dc, pen.color);
    const lines = placed(dc, points);
    if (pen.width <= 1) {
      for (const { points: line, closed } of lines) {
        const at = line.map(({ x, y }) => ({ x: Math.round(x), y: Math.round(y) }));
        if (closed) at.push(at[0]);
        for (let i = 1; i < at.length; i++) penLine(ctx, at[i - 1].x, at[i - 1].y, at[i].x, at[i].y);
      }
      return;
    }
    for (const [l, t, r, b] of polygonShape(widen(lines, strokeOf(dc, pen)).map(outline => outline.points), true)) ctx.fillRect(l, t, r - l, b - t);
  };
  for (const [name, steps] of [['FillPath', [fillPath]], ['StrokePath', [strokePath]], ['StrokeAndFillPath', [fillPath, strokePath]]] as const) {
    consume(name, 1, 0, (dc, points) => {
      drawWithRop2(dc, dc.rop2, () => { for (const step of steps) step(dc, points); });
      emu.syncDCToCanvas(emu.readArg(0));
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
