import type { Emulator } from '../../emulator';
import type { Box } from '../../rect-list';
import { PS_INSIDEFRAME, PS_NULL, WINDING } from '../types';
import { figureBuilders, type ArcArea, type PathInfo } from './figures';
import { brushLayer, paintLayers, penLayer, strokeLayers, type Layer } from './paint-layers';
import { arcCurves, outlinesOf, PT_BEZIERTO, PT_CLOSEFIGURE, PT_LINETO, PT_MOVETO, type Outline, type PathPoint, type Point } from './path-shape';
import { dashesOf, PEN_STYLE, selectedPen } from './pen-line';
import { boxShape, combine, ellipseShape, inBoth, inFirstOnly, move, polygonShape, type Shape } from './region-shape';
import { scaleOf } from './scaling';
import type { DCInfo } from './types';

/** Functions that only draw lines, and those whose figures are filled too, with the number of their arguments */
const LINES: Record<string, number> = { LineTo: 3, PolylineTo: 3, PolyBezierTo: 3, Polyline: 3, PolyBezier: 3, PolyPolyline: 4, PolyDraw: 4, Arc: 9, ArcTo: 9, AngleArc: 6 };
const AREAS: Record<string, number> = { Polygon: 3, PolyPolygon: 4, Chord: 9, Pie: 9 };
const ARCS = ['Arc', 'Chord', 'Pie'];

/** The pixels at the border of a shape, which touch each other at least at their corners */
function rim(shape: Shape): Shape {
  const inner = [[1, 0], [-1, 0], [0, 1], [0, -1]].reduce((left, [x, y]) => combine(left, move(shape, x, y), inBoth), shape);
  return combine(shape, inner, inFirstOnly);
}

/** The part of a rim that lies between two angles */
function partOfRim(boxes: Box[], { box: [left, top, right, bottom], center, start, sweep }: ArcArea): Box[] {
  const rx = (right - left) / 2 || 1, ry = (bottom - top) / 2 || 1, turn = 2 * Math.PI, slack = 1e-6;
  const inside = (x: number, y: number) => {
    const angle = Math.atan2((y - center.y) / ry, (x - center.x) / rx) - start, along = ((sweep < 0 ? -angle : angle) % turn + turn) % turn;
    return along <= Math.abs(sweep) + slack || along >= turn - slack;
  };
  return boxes.flatMap(([l, t, r, b]) => {
    const pixels: Box[] = [];
    for (let y = t; y < b; y++) for (let x = l; x < r; x++) if (inside(x, y)) pixels.push([x, y, x + 1, y + 1]);
    return pixels;
  });
}

/** Lines, curves and filled figures. All of them are made of whole pixels. */
export function registerFigures(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { figures, box, arcArea } = figureBuilders(emu), int = (i: number) => emu.readArg(i) | 0;
  const hasPen = (dc: DCInfo) => { const pen = selectedPen(emu, dc); return !!pen && (pen.style & PEN_STYLE) !== PS_NULL; };
  /** A box whose lines are drawn by a wide pen of the style PS_INSIDEFRAME is as much smaller */
  const insideFrame = (dc: DCInfo, [left, top, right, bottom]: Box): Box => {
    const pen = selectedPen(emu, dc), { width, style } = pen ?? { width: 0, style: 0 };
    if ((style & PEN_STYLE) !== PS_INSIDEFRAME || width < 2) return [left, top, right, bottom];
    const before = width >> 1, after = (width - 1) >> 1;
    return [left + before, top + before, right - after, bottom - after];
  };

  const thinArc = (dc: DCInfo, name: string): Layer[] | null => {
    const pen = selectedPen(emu, dc);
    if (!ARCS.includes(name) || !pen || pen.width > 1 || dashesOf(pen)) return null;
    const area = arcArea(dc), [left, top, right, bottom] = area.box;
    if (left > right || top > bottom) return [];
    const ring = penLayer(dc, pen.color, partOfRim(rim(ellipseShape(left, top, right, bottom, right - left + 1, bottom - top + 1)), area));
    if (name === 'Arc') return [ring];
    const curve = arcCurves(area.center.x, area.center.y, (right - left) / 2, (bottom - top) / 2, area.start, area.sweep), ends = [curve[curve.length - 1], curve[0]];
    return [ring, ...strokeLayers(emu, dc, [{ points: name === 'Pie' ? [ends[0], area.center, ends[1]] : ends, closed: false }])];
  };

  for (const [table, filled] of [[LINES, false], [AREAS, true]] as const) {
    for (const [name, count] of Object.entries(table)) {
      gdi32.register(name, count, () => {
        const hdc = emu.readArg(0), dc = emu.getDC(hdc), path: PathInfo = { open: true, points: [], fresh: true };
        const result = dc ? figures[name](dc, path) : 0;
        if (!dc || !result) return 0;
        const outlines = outlinesOf(path.points), layers: Layer[] = [];
        if (filled) layers.push(...brushLayer(emu, dc, polygonShape(outlines.map(({ points }) => points), dc.polyFillMode === WINDING)));
        if (hasPen(dc)) layers.push(...thinArc(dc, name) ?? strokeLayers(emu, dc, outlines));
        paintLayers(emu, hdc, dc, layers);
        return 1;
      });
    }
  }

  /** Rectangle, Ellipse and RoundRect; the corners are `width` and `height` pixels large */
  const rounded = (corner: (dc: DCInfo, size: Point) => Point) => () => {
    const hdc = emu.readArg(0), dc = emu.getDC(hdc);
    if (!dc) return 0;
    const pen = selectedPen(emu, dc), drawn = hasPen(dc), [left, top, right, bottom] = insideFrame(dc, box(dc));
    const size = { x: right - left + 1, y: bottom - top + 1 }, { x: cw, y: ch } = corner(dc, size), layers: Layer[] = [];
    if (size.x <= 0 || size.y <= 0) return 1;
    const square = !cw || !ch, shape = (less: number): Shape => (square ? boxShape(left, top, right + 1 - less, bottom + 1 - less) : ellipseShape(left, top, right - less, bottom - less, cw, ch));
    // Without a pen, the right and the bottom edge belong to nothing; a wide one covers more than they have
    layers.push(...brushLayer(emu, dc, shape(drawn && pen!.width <= 1 ? 0 : 1)));
    if (drawn && pen) {
      const thin = pen.width <= 1 && !dashesOf(pen);
      layers.push(...(thin ? [penLayer(dc, pen.color, rim(shape(0)))] : strokeLayers(emu, dc, [square ? rectangle(left, top, right, bottom) : roundedOutline(left, top, right, bottom, cw, ch)])));
    }
    paintLayers(emu, hdc, dc, layers);
    return 1;
  };
  const rectangle = (left: number, top: number, right: number, bottom: number): Outline =>
    ({ points: [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }], closed: true });
  const roundedOutline = (left: number, top: number, right: number, bottom: number, cw: number, ch: number): Outline => {
    const rx = Math.max(0, cw - 1) / 2, ry = Math.max(0, ch - 1) / 2, quarter = Math.PI / 2;
    const points = ([[right - rx, top + ry, -quarter], [right - rx, bottom - ry, 0], [left + rx, bottom - ry, quarter], [left + rx, top + ry, 2 * quarter]] as const).flatMap(([x, y, angle], i): PathPoint[] => {
      const [first, ...rest] = arcCurves(x, y, rx, ry, angle, quarter);
      return [{ ...first, type: i ? PT_LINETO : PT_MOVETO }, ...rest.map(point => ({ ...point, type: PT_BEZIERTO }))];
    });
    points[points.length - 1].type |= PT_CLOSEFIGURE;
    return outlinesOf(points)[0];
  };
  gdi32.register('Rectangle', 5, rounded(() => ({ x: 0, y: 0 })));
  gdi32.register('Ellipse', 5, rounded((_, size) => size));
  gdi32.register('RoundRect', 7, rounded((dc, size) => {
    const scale = scaleOf(dc), limited = (value: number, by: number, most: number) => Math.min(Math.round(Math.abs(value * by)), most);
    return { x: limited(int(5), scale.x, size.x), y: limited(int(6), scale.y, size.y) };
  }));
}
