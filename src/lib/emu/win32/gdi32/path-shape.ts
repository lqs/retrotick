// The geometry of paths: figures of lines and Bézier curves, in device coordinates

export interface Point { x: number; y: number }
export const PT_CLOSEFIGURE = 1, PT_LINETO = 2, PT_BEZIERTO = 4, PT_MOVETO = 6;
const PT_KIND = PT_LINETO | PT_BEZIERTO;

/** As GetPath has it: each figure starts with a PT_MOVETO, curves are three PT_BEZIERTO in a row */
export interface PathPoint extends Point { type: number }
/** A figure without curves */
export interface Outline { points: Point[]; closed: boolean; /** Some of its lines stand for curves */ curved?: boolean }

export const kindOfPoint = ({ type }: PathPoint): number => type & PT_KIND;

/** Distance that a flattened curve may be away from the real one */
const FLATNESS = 0.2, MAX_STEPS = 64;

function flattenCurve([a, b, c, d]: Point[], add: (point: Point) => void): void {
  const bend = Math.max(Math.hypot(a.x - 2 * b.x + c.x, a.y - 2 * b.y + c.y), Math.hypot(b.x - 2 * c.x + d.x, b.y - 2 * c.y + d.y));
  const steps = Math.min(MAX_STEPS, Math.max(1, Math.ceil(Math.sqrt(0.75 * bend / FLATNESS))));
  for (let i = 1; i < steps; i++) {
    const t = i / steps, s = 1 - t, [p, q, r, u] = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
    add({ x: p * a.x + q * b.x + r * c.x + u * d.x, y: p * a.y + q * b.y + r * c.y + u * d.y });
  }
  add(d);
}

/** The figures of a path with lines in place of curves */
export function outlinesOf(path: PathPoint[]): Outline[] {
  const outlines: Outline[] = [];
  let figure: Outline = { points: [], closed: false };
  for (let i = 0; i < path.length; i++) {
    const point = path[i], kind = kindOfPoint(point);
    if (kind === PT_MOVETO) outlines.push(figure = { points: [point], closed: false });
    else if (kind === PT_BEZIERTO && i + 2 < path.length) {
      flattenCurve([figure.points[figure.points.length - 1], point, path[i + 1], path[i + 2]], added => figure.points.push(added));
      figure.curved = true;
      i += 2;
    } else figure.points.push(point);
    if (path[i].type & PT_CLOSEFIGURE) figure.closed = true;
  }
  return outlines.map(({ points, closed, curved }) => ({ points: points.map(({ x, y }) => ({ x, y })), closed, curved }));
}

export const pathOf = (outlines: Outline[]): PathPoint[] => outlines.flatMap(({ points, closed }) =>
  points.map((point, i) => ({ ...point, type: i ? PT_LINETO | (closed && i === points.length - 1 ? PT_CLOSEFIGURE : 0) : PT_MOVETO })));

/** Part of an ellipse as curves: the point where it starts and three for each of them. Angles grow clockwise, as y does. */
export function arcCurves(cx: number, cy: number, rx: number, ry: number, start: number, sweep: number): Point[] {
  const parts = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9)), step = sweep / parts, handle = 4 / 3 * Math.tan(step / 4);
  const at = (angle: number, along = 0): Point => ({
    x: cx + rx * (Math.cos(angle) - along * Math.sin(angle)), y: cy + ry * (Math.sin(angle) + along * Math.cos(angle)),
  });
  const points = [at(start)];
  for (let i = 0; i < parts; i++) {
    const from = start + i * step, to = from + step;
    points.push(at(from, handle), at(to, -handle), at(to));
  }
  return points;
}

/** The angle at which a line from the middle of an ellipse to a point crosses it */
export const ellipseAngle = (cx: number, cy: number, rx: number, ry: number, x: number, y: number): number => Math.atan2((y - cy) * (Math.abs(rx) || 1), (x - cx) * (Math.abs(ry) || 1));

/** The angle from one direction to another, all around when they are the same */
export function sweepBetween(start: number, end: number, clockwise: boolean): number {
  const turn = 2 * Math.PI, sweep = ((end - start) % turn + turn) % turn;
  return clockwise ? sweep || turn : (sweep || turn) === turn ? -turn : sweep - turn;
}

export const JOIN_ROUND = 0, JOIN_BEVEL = 1, JOIN_MITER = 2;
export const CAP_ROUND = 0, CAP_SQUARE = 1, CAP_FLAT = 2;
export interface Stroke { width: number; join: number; cap: number; miterLimit: number }

/** The area that a pen covers on its way along lines, as closed figures that are filled by the winding rule */
export function widen(outlines: Outline[], { width, join, cap, miterLimit }: Stroke): Outline[] {
  const radius = width / 2, result: Outline[] = [];
  const arc = (center: Point, from: number, sweep: number): Point[] => {
    const points: Point[] = [], curve = arcCurves(center.x, center.y, radius, radius, from, sweep);
    for (let i = 0; i + 3 < curve.length; i += 3) flattenCurve(curve.slice(i, i + 4), point => points.push(point));
    return [curve[0], ...points];
  };
  /** One side of the lines, on the left of the direction they are followed in */
  const side = (points: Point[], closed: boolean): Point[] => {
    const count = points.length, edge: Point[] = [], lines = closed ? count : count - 1;
    const angle = (i: number) => Math.atan2(points[(i + 1) % count].y - points[i % count].y, points[(i + 1) % count].x - points[i % count].x);
    const beside = (point: Point, direction: number): Point => ({ x: point.x + radius * Math.sin(direction), y: point.y - radius * Math.cos(direction) });
    for (let i = 0; i < lines; i++) {
      const direction = angle(i), end = points[(i + 1) % count];
      edge.push(beside(points[i], direction), beside(end, direction));
      if (!closed && i === lines - 1) break;
      const next = angle((i + 1) % lines), turn = Math.atan2(Math.sin(next - direction), Math.cos(next - direction));
      if (turn <= 0) { edge.push(end); continue; } // the inner side of the corner
      const miter = 1 / Math.cos(turn / 2);
      if (join === JOIN_ROUND) edge.push(...arc(end, direction - Math.PI / 2, turn));
      else if (join === JOIN_MITER && miter <= miterLimit) {
        const middle = beside(end, direction + turn / 2);
        edge.push({ x: end.x + (middle.x - end.x) * miter, y: end.y + (middle.y - end.y) * miter });
      }
    }
    return edge;
  };
  for (const outline of outlines) {
    const points = outline.points.filter((point, i, all) => !i || point.x !== all[i - 1].x || point.y !== all[i - 1].y);
    const last = points[points.length - 1];
    if (outline.closed && points.length > 1 && last.x === points[0].x && last.y === points[0].y) points.pop();
    if (!points.length) continue;
    if (points.length === 1) {
      const [{ x, y }] = points, corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      if (cap === CAP_ROUND) result.push({ points: arc(points[0], 0, 2 * Math.PI), closed: true });
      else if (cap === CAP_SQUARE) result.push({ points: corners.map(([dx, dy]) => ({ x: x + dx * radius, y: y + dy * radius })), closed: true });
      continue;
    }
    const back = [...points].reverse();
    if (outline.closed && points.length > 2) {
      result.push({ points: side(points, true), closed: true }, { points: side(back, true), closed: true });
      continue;
    }
    const ending = (line: Point[]): Point[] => { // around the last point
      const end = line[line.length - 1], before = line[line.length - 2], direction = Math.atan2(end.y - before.y, end.x - before.x);
      if (cap === CAP_ROUND) return arc(end, direction - Math.PI / 2, Math.PI);
      if (cap !== CAP_SQUARE) return [];
      const ahead = { x: radius * Math.cos(direction), y: radius * Math.sin(direction) };
      return [{ x: end.x + ahead.y + ahead.x, y: end.y - ahead.x + ahead.y }, { x: end.x - ahead.y + ahead.x, y: end.y + ahead.x + ahead.y }];
    };
    result.push({ points: [...side(points, false), ...ending(points), ...side(back, false), ...ending(back)], closed: true });
  }
  return result;
}

const MIN_DISTANCE = 0.3;
/** Leaves out points that lie almost on the line between their neighbours (Douglas-Peucker) */
function simplify(points: Point[]): Point[] {
  if (points.length < 3) return points;
  const a = points[0], b = points[points.length - 1], length = Math.hypot(b.x - a.x, b.y - a.y);
  let farthest = 0, distance = 0;
  points.forEach((point, i) => {
    const away = length ? Math.abs((b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x)) / length : Math.hypot(point.x - a.x, point.y - a.y);
    if (away > distance) { distance = away; farthest = i; }
  });
  return distance <= MIN_DISTANCE ? [a, b] : [...simplify(points.slice(0, farthest + 1)).slice(0, -1), ...simplify(points.slice(farthest))];
}

/** The borders of the covered part of a picture, `scale` pixels of which make one unit */
export function trace(covered: (x: number, y: number) => boolean, width: number, height: number, scale: number): Outline[] {
  // Steps along the borders of pixels, the covered side on the right; two can start at a corner
  const steps = new Map<number, number[]>(), row = width + 1;
  const step = (from: number, to: number) => { const known = steps.get(from); if (known) known.push(to); else steps.set(from, [to]); };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!covered(x, y)) continue;
      const at = y * row + x;
      if (!y || !covered(x, y - 1)) step(at, at + 1);
      if (x === width - 1 || !covered(x + 1, y)) step(at + 1, at + row + 1);
      if (y === height - 1 || !covered(x, y + 1)) step(at + row + 1, at + row);
      if (!x || !covered(x - 1, y)) step(at + row, at);
    }
  }
  const outlines: Outline[] = [];
  for (const start of steps.keys()) {
    while (steps.get(start)?.length) {
      const loop: Point[] = [];
      let at = start;
      do {
        loop.push({ x: (at % row) / scale, y: Math.floor(at / row) / scale });
        at = steps.get(at)!.pop()!;
      } while (at !== start);
      const middle = loop.length >> 1;
      outlines.push({ points: [...simplify(loop.slice(0, middle + 1)).slice(0, -1), ...simplify([...loop.slice(middle), loop[0]]).slice(0, -1)], closed: true });
    }
  }
  return outlines;
}
