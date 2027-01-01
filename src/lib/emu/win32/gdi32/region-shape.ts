import type { Box } from '../../rect-list';

/**
 * A region: boxes that do not overlap, in bands from the top down. The boxes of a band have
 * the same top and bottom and go from left to right without touching.
 */
export type Shape = Box[];

type Keep = (inFirst: boolean, inSecond: boolean) => boolean;
export const inBoth: Keep = (a, b) => a && b;
export const inEither: Keep = (a, b) => a || b;
export const inOne: Keep = (a, b) => a !== b;
export const inFirstOnly: Keep = (a, b) => a && !b;

/** Beyond any coordinate used for drawing */
export const EVERYWHERE: Shape = [[-1e7, -1e7, 1e7, 1e7]];

/** A box given by two corners */
export const boxShape = (x0: number, y0: number, x1: number, y1: number): Shape =>
  (x0 === x1 || y0 === y1 ? [] : [[Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)]]);

/** Adds a band; `edges` are the left and right sides in turn */
function addBand(shape: Shape, last: { from: number }, top: number, bottom: number, edges: number[]): void {
  if (!edges.length) return;
  const same = shape.length - last.from === edges.length / 2 && shape[last.from]?.[3] === top
    && shape.slice(last.from).every((box, i) => box[0] === edges[2 * i] && box[2] === edges[2 * i + 1]);
  if (same) {
    for (let i = last.from; i < shape.length; i++) shape[i][3] = bottom;
    return;
  }
  last.from = shape.length;
  for (let i = 0; i < edges.length; i += 2) shape.push([edges[i], top, edges[i + 1], bottom]);
}

const ascending = (a: number, b: number) => a - b;

export function combine(a: Shape, b: Shape, keep: Keep): Shape {
  const result: Shape = [], last = { from: 0 };
  const rows = [...new Set([...a, ...b].flatMap(box => [box[1], box[3]]))].sort(ascending);
  let atA = 0, atB = 0;
  for (let row = 0; row + 1 < rows.length; row++) {
    const top = rows[row];
    while (atA < a.length && a[atA][3] <= top) atA++;
    while (atB < b.length && b[atB][3] <= top) atB++;
    const sides = (shape: Shape, from: number) => {
      const found: number[] = [];
      for (let i = from; i < shape.length && shape[i][1] <= top; i++) found.push(shape[i][0], shape[i][2]);
      return found;
    };
    const first = sides(a, atA), second = sides(b, atB), edges: number[] = [];
    let i = 0, j = 0, inside = false;
    while (i < first.length || j < second.length) {
      const x = Math.min(first[i] ?? Infinity, second[j] ?? Infinity);
      while (first[i] === x) i++;
      while (second[j] === x) j++;
      if (keep(i % 2 === 1, j % 2 === 1) !== inside) { inside = !inside; edges.push(x); }
    }
    addBand(result, last, top, rows[row + 1], edges);
  }
  return result;
}

/** A region of any boxes, which may overlap */
export function shapeOf(boxes: Box[]): Shape {
  if (boxes.length < 2) return boxes.flatMap(box => (box[0] < box[2] && box[1] < box[3] ? [[...box] as Box] : []));
  const middle = boxes.length >> 1;
  return combine(shapeOf(boxes.slice(0, middle)), shapeOf(boxes.slice(middle)), inEither);
}

export const move = (shape: Shape, dx: number, dy: number): Shape => shape.map(([l, t, r, b]) => [l + dx, t + dy, r + dx, b + dy]);

/** The smallest box around a region; all zero for an empty one */
export function bounds(shape: Shape): Box {
  if (!shape.length) return [0, 0, 0, 0];
  let left = Infinity, right = -Infinity;
  for (const box of shape) { left = Math.min(left, box[0]); right = Math.max(right, box[2]); }
  return [left, shape[0][1], right, shape[shape.length - 1][3]];
}

export const contains = (shape: Shape, x: number, y: number): boolean => shape.some(([l, t, r, b]) => x >= l && x < r && y >= t && y < b);
export const touches = (shape: Shape, [left, top, right, bottom]: Box): boolean => shape.some(([l, t, r, b]) => left < r && l < right && top < b && t < bottom);
export const sameShape = (a: Shape, b: Shape): boolean => a.length === b.length && a.every((box, i) => box.every((edge, side) => edge === b[i][side]));

/** A box with corners of the given size; as large as the box for an ellipse */
export function roundedShape(x0: number, y0: number, x1: number, y1: number, cornerWidth: number, cornerHeight: number): Shape {
  const [box] = boxShape(x0, y0, x1, y1);
  if (!box) return [];
  const [left, top, right, bottom] = box, shape: Shape = [], last = { from: 0 };
  const rx = Math.min(Math.abs(cornerWidth), right - left) / 2, ry = Math.min(Math.abs(cornerHeight), bottom - top) / 2;
  for (let y = top; y < bottom; y++) {
    const above = top + ry - (y + 0.5), below = y + 0.5 - (bottom - ry), off = Math.max(above, below, 0);
    const inset = ry && off ? Math.round(rx * (1 - Math.sqrt(Math.max(0, 1 - (off / ry) ** 2)))) : 0;
    if (left + inset < right - inset) addBand(shape, last, y, y + 1, [left + inset, right - inset]);
  }
  return shape;
}

/** The inside of closed lines; `winding` as opposed to alternate filling */
export function polygonShape(polygons: { x: number; y: number }[][], winding: boolean): Shape {
  const sides = polygons.flatMap(points => points.map((point, i) => [point, points[(i + 1) % points.length]])).filter(([a, b]) => a.y !== b.y);
  if (!sides.length) return [];
  const rows = sides.flatMap(([a, b]) => [a.y, b.y]), shape: Shape = [], last = { from: 0 };
  const bottom = rows.reduce((a, b) => Math.max(a, b));
  for (let y = Math.floor(rows.reduce((a, b) => Math.min(a, b))); y < bottom; y++) {
    const crossings = sides.filter(([a, b]) => (a.y <= y + 0.5) !== (b.y <= y + 0.5))
      .map(([a, b]) => ({ x: Math.ceil(a.x + (y + 0.5 - a.y) * (b.x - a.x) / (b.y - a.y) - 0.5), way: a.y < b.y ? 1 : -1 }))
      .sort((a, b) => a.x - b.x);
    const edges: number[] = [];
    let count = 0;
    for (const { x, way } of crossings) {
      const before = count !== 0;
      count = winding ? count + way : 1 - count;
      if (before === (count !== 0)) continue;
      if (edges[edges.length - 1] === x) edges.pop(); else edges.push(x);
    }
    addBand(shape, last, y, y + 1, edges);
  }
  return shape;
}
