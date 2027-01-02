import type { Emulator } from '../../emulator';
import { ERROR_INVALID_PARAMETER, SIZEOF_POINT } from '../types';
import { deviceToLogical, logicalToDevice } from './map-mode';
import { arcCurves, ellipseAngle, kindOfPoint, PT_BEZIERTO, PT_CLOSEFIGURE, PT_LINETO, PT_MOVETO, sweepBetween, type PathPoint, type Point } from './path-shape';
import { scaleOf } from './scaling';
import type { DCInfo } from './types';

/** The path of a DC: `open` between BeginPath and EndPath, where drawing functions add to it */
export interface PathInfo {
  open: boolean;
  points: PathPoint[];
  /** The next line begins a figure at the current position */
  fresh: boolean;
}

export const AD_COUNTERCLOCKWISE = 1, AD_CLOCKWISE = 2;

/** Adds what a drawing function draws to a path; -1 when there is nothing to draw, 0 after an error */
export type Add = (dc: DCInfo, path: PathInfo) => number;
/** Part of an ellipse: its box without the right and the bottom edge, and the angles in it */
export interface ArcArea { box: [number, number, number, number]; center: Point; start: number; sweep: number }

/** The drawing functions as figures in device coordinates, for paths and for drawing itself */
export function figureBuilders(emu: Emulator) {
  const { memory } = emu, int = (i: number) => emu.readArg(i) | 0;
  const fail = (error: number): number => { emu.lastError = error; return 0; };
  const number = new DataView(new ArrayBuffer(4)), float = (i: number) => { number.setUint32(0, emu.readArg(i)); return number.getFloat32(0); };
  const readPoints = (at: number, count: number): Point[] => Array.from({ length: Math.max(0, count) }, (_, i) =>
    ({ x: memory.readI32(at + i * SIZEOF_POINT), y: memory.readI32(at + i * SIZEOF_POINT + 4) }));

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
  const arcArea = (dc: DCInfo): ArcArea => {
    const area = box(dc), [left, top, right, bottom] = area, center = { x: (left + right) / 2, y: (top + bottom) / 2 };
    const [start, end] = device(dc, [{ x: int(5), y: int(6) }, { x: int(7), y: int(8) }]).map(({ x, y }) => ellipseAngle(center.x, center.y, (right - left) / 2, (bottom - top) / 2, x, y));
    return { box: area, center, start, sweep: sweepBetween(start, end, clockwise(dc)) };
  };
  const arc = (dc: DCInfo): { center: Point; curves: Point[] } => {
    const { box: [left, top, right, bottom], center, start, sweep } = arcArea(dc);
    return { center, curves: arcCurves(center.x, center.y, (right - left) / 2, (bottom - top) / 2, start, sweep) };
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

  const figures: Record<string, Add> = {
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
  return { figures, box, arcArea, close };
}
