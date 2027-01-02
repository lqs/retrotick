/** glMap and glEvalCoord: curves and surfaces from control points */
import * as GL from './constants';
import { binomial } from './matrix';
import type { Assembler } from './primitives';
import type { GLState } from './state';

/** `points` holds them one after another, those along v together for a surface */
export interface EvaluatorMap { size: number; order: [u: number, v: number]; domain: [u1: number, u2: number, v1: number, v2: number]; points: Float64Array }
/** Values of each kind of map, in the order of their names: colour, index, normal, four kinds of texture coordinates, two of vertices */
const SIZES = [4, 1, 3, 1, 2, 3, 4, 3, 4];
const COLOR = 0, INDEX = 1, NORMAL = 2, FIRST_TEXTURE = 3, LAST_TEXTURE = 6, VERTEX_3 = 7, VERTEX_4 = 8;
export const mapSize = (target: number): number | undefined => SIZES[target - (target >= GL.MAP2_COLOR_4 ? GL.MAP2_COLOR_4 : GL.MAP1_COLOR_4)];

/** Weights of the control points at `t`, or of how fast the curve changes there */
function weights(order: number, t: number, derivative = false): number[] {
  const n = order - 1;
  if (!derivative) return Array.from({ length: order }, (_, i) => binomial(n, i) * t ** i * (1 - t) ** (n - i));
  if (!n) return [0];
  const lower = weights(n, t);
  return Array.from({ length: order }, (_, i) => n * ((lower[i - 1] ?? 0) - (lower[i] ?? 0)));
}

export class Evaluators {
  maps = new Map<number, EvaluatorMap>();
  constructor(private state: GLState, private assembler: Assembler) {}

  get(target: number): EvaluatorMap {
    const known = this.maps.get(target);
    if (known) return known;
    const size = mapSize(target)!, first = Float64Array.from({ length: size }, (_, i) => (i === 3 || (target === GL.MAP1_COLOR_4 || target === GL.MAP2_COLOR_4) ? 1 : 0));
    if (size === 3 && (target === GL.MAP1_NORMAL || target === GL.MAP2_NORMAL)) first[2] = 1;
    return { size, order: [1, 1], domain: [0, 1, 0, 1], points: first };
  }

  private sum({ size, order: [, vOrder], points }: EvaluatorMap, along: number[], across: number[]): number[] {
    const out = new Array<number>(size).fill(0);
    along.forEach((u, i) => across.forEach((v, j) => {
      const weight = u * v, at = (i * vOrder + j) * size;
      if (weight) for (let c = 0; c < size; c++) out[c] += weight * points[at + c];
    }));
    return out;
  }

  /** glEvalCoord1 (without `v`) and glEvalCoord2 */
  coordinate(u: number, v?: number): void {
    const { state, assembler } = this, { current } = state.attributes, first = v === undefined ? GL.MAP1_COLOR_4 : GL.MAP2_COLOR_4;
    const value = (kind: number): number[] | null => {
      const map = state.caps.has(first + kind) ? this.get(first + kind) : null;
      if (!map) return null;
      const { order, domain: [u1, u2, v1, v2] } = map;
      return this.sum(map, weights(order[0], (u - u1) / (u2 - u1)), v === undefined ? [1] : weights(order[1], (v - v1) / (v2 - v1)));
    };
    const vertex = value(VERTEX_4) ?? value(VERTEX_3);
    if (!vertex) return;
    const { color, normal, texCoord, index } = current;
    current.color = value(COLOR) ?? color;
    current.index = value(INDEX)?.[0] ?? index;
    for (let kind = LAST_TEXTURE; kind >= FIRST_TEXTURE; kind--) {
      const found = value(kind);
      if (!found) continue;
      current.texCoord = [[...found, ...[0, 0, 0, 1].slice(found.length)], ...texCoord.slice(1)];
      break;
    }
    current.normal = (v !== undefined && state.caps.has(GL.AUTO_NORMAL) ? this.normalAt(u, v) : value(NORMAL)) ?? normal;
    assembler.vertex(vertex[0], vertex[1], vertex[2], vertex[3] ?? 1);
    Object.assign(current, { color, normal, texCoord, index });
  }

  /** At right angles to the surface */
  private normalAt(u: number, v: number): number[] | null {
    const target = this.state.caps.has(GL.MAP2_VERTEX_4) ? GL.MAP2_VERTEX_4 : GL.MAP2_VERTEX_3, map = this.get(target), { order, domain: [u1, u2, v1, v2] } = map;
    const s = (u - u1) / (u2 - u1), t = (v - v1) / (v2 - v1);
    const place = this.sum(map, weights(order[0], s), weights(order[1], t));
    const flat = (d: number[]): number[] => (map.size === 4 ? [0, 1, 2].map(i => d[i] * place[3] - place[i] * d[3]) : d);
    const du = flat(this.sum(map, weights(order[0], s, true), weights(order[1], t))), dv = flat(this.sum(map, weights(order[0], s), weights(order[1], t, true)));
    const turn = (u2 < u1 ? -1 : 1) * (v2 < v1 ? -1 : 1);
    const n = [du[1] * dv[2] - du[2] * dv[1], du[2] * dv[0] - du[0] * dv[2], du[0] * dv[1] - du[1] * dv[0]], length = Math.hypot(...n) * turn;
    return length ? n.map(x => x / length) : null;
  }

  point(i: number, j?: number): void {
    const { one: [n, u1, u2], two: [un, a1, a2, vn, b1, b2] } = this.state.attributes.grid;
    const at = (step: number, count: number, from: number, to: number): number => (step === count ? to : from + step * (to - from) / count);
    if (j === undefined) this.coordinate(at(i, n, u1, u2));
    else this.coordinate(at(i, un, a1, a2), at(j, vn, b1, b2));
  }
  mesh1(mode: number, from: number, to: number): void {
    this.run(mode === GL.POINT ? GL.POINTS : GL.LINE_STRIP, from, to, i => this.point(i));
  }
  mesh2(mode: number, i1: number, i2: number, j1: number, j2: number): void {
    if (mode === GL.FILL) {
      for (let j = j1; j < j2; j++) this.run(GL.QUAD_STRIP, i1, i2, i => { this.point(i, j); this.point(i, j + 1); });
      return;
    }
    const shape = mode === GL.POINT ? GL.POINTS : GL.LINE_STRIP;
    for (let j = j1; j <= j2; j++) this.run(shape, i1, i2, i => this.point(i, j));
    if (mode === GL.LINE) for (let i = i1; i <= i2; i++) this.run(shape, j1, j2, j => this.point(i, j));
  }
  private run(shape: number, from: number, to: number, each: (i: number) => void): void {
    this.assembler.begin(shape);
    for (let i = from; i <= to; i++) each(i);
    this.assembler.end();
  }
}
