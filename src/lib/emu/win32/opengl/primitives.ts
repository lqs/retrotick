/** glBegin to glEnd: making triangles, lines and points of the vertices */
import * as GL from './constants';
import type { Hits } from './hits';
import { transform } from './matrix';
import { COLOR, EDGE, KIND_LINE, KIND_POINT, KIND_POLYGON, KIND_WIDE_LINE, NORMAL, OFFSET, STRIDE, TEXCOORD, type Pipeline } from './pipeline';
import type { GLState } from './state';

/** Nearest to the eye that the end of a line is taken to be when its width is worked out */
const MIN_W = 1e-5;

/** The vertices of each polygon, in order; the one whose colour counts with flat shading is given apart */
export function polygonsOf(mode: number, count: number): { corners: number[]; provoking: number }[] {
  const out: { corners: number[]; provoking: number }[] = [];
  const add = (provoking: number, ...corners: number[]): void => { out.push({ corners, provoking }); };
  switch (mode) {
    case GL.TRIANGLES: for (let i = 0; i + 2 < count; i += 3) add(i + 2, i, i + 1, i + 2); break;
    case GL.TRIANGLE_STRIP: for (let i = 0; i + 2 < count; i++) { if (i & 1) add(i + 2, i + 1, i, i + 2); else add(i + 2, i, i + 1, i + 2); } break;
    case GL.TRIANGLE_FAN: for (let i = 1; i + 1 < count; i++) add(i + 1, 0, i, i + 1); break;
    case GL.QUADS: for (let i = 0; i + 3 < count; i += 4) add(i + 3, i, i + 1, i + 2, i + 3); break;
    case GL.QUAD_STRIP: for (let i = 0; i + 3 < count; i += 2) add(i + 3, i, i + 1, i + 3, i + 2); break;
    case GL.POLYGON: if (count > 2) add(0, ...Array.from({ length: count }, (_, i) => i)); break;
  }
  return out;
}

/** The ends of each line; `first` starts the pattern of a stippled one again */
export function linesOf(mode: number, count: number): { from: number; to: number; first: boolean }[] {
  const out: { from: number; to: number; first: boolean }[] = [];
  if (mode === GL.LINES) for (let i = 0; i + 1 < count; i += 2) out.push({ from: i, to: i + 1, first: true });
  else if (mode === GL.LINE_STRIP || mode === GL.LINE_LOOP) for (let i = 0; i + 1 < count; i++) out.push({ from: i, to: i + 1, first: !i });
  if (mode === GL.LINE_LOOP && count > 1) out.push({ from: count - 1, to: 0, first: false });
  return out;
}

const isPolygonMode = (mode: number): boolean => mode >= GL.TRIANGLES;

export class Assembler {
  /** Of the glBegin that is open, or -1 */
  mode = -1;
  private first = 0;
  private stipple = 0;

  constructor(private state: GLState, public pipeline: Pipeline, private hits: Hits) {}

  begin(mode: number): void {
    this.mode = mode;
    this.first = this.pipeline.vertexCount;
  }

  vertex(x: number, y: number, z: number, w: number): void {
    if (this.mode < 0) return;
    const { pipeline, state: { attributes: { current } } } = this, at = pipeline.reserve(), v = pipeline.vertices, { normal, color, texCoord: [one, two] } = current;
    v[at] = x; v[at + 1] = y; v[at + 2] = z; v[at + 3] = w;
    v[at + NORMAL] = normal[0]; v[at + NORMAL + 1] = normal[1]; v[at + NORMAL + 2] = normal[2];
    v[at + EDGE] = current.edgeFlag ? 1 : 0;
    v[at + COLOR] = color[0]; v[at + COLOR + 1] = color[1]; v[at + COLOR + 2] = color[2]; v[at + COLOR + 3] = color[3];
    v[at + TEXCOORD] = one[0]; v[at + TEXCOORD + 1] = one[1]; v[at + TEXCOORD + 2] = one[2]; v[at + TEXCOORD + 3] = one[3];
    v[at + TEXCOORD + 4] = two[0]; v[at + TEXCOORD + 5] = two[1]; v[at + TEXCOORD + 6] = two[2]; v[at + TEXCOORD + 7] = two[3];
    v[at + OFFSET] = v[at + OFFSET + 1] = v[at + OFFSET + 2] = 0;
  }

  end(): void {
    this.assemble();
    this.mode = -1;
  }

  /**
   * The material changes between two vertices: what is complete is drawn with the old one. For strips and fans the
   * vertices that the next triangle needs stay.
   */
  split(): void {
    const { pipeline, mode, first } = this, count = pipeline.vertexCount - first;
    if (mode < 0 || !count || mode === GL.POLYGON || mode === GL.LINE_LOOP) return;
    const size = mode === GL.LINES ? 2 : mode === GL.TRIANGLES ? 3 : mode === GL.QUADS ? 4 : 1;
    let keep: number[] = [];
    if (mode === GL.LINE_STRIP) keep = [count - 1];
    else if (mode === GL.TRIANGLE_FAN) keep = count > 1 ? [0, count - 1] : [0];
    // An odd triangle of a strip is turned round: the strip goes on with an even one
    else if (mode === GL.TRIANGLE_STRIP || mode === GL.QUAD_STRIP) keep = count & 1 && count > 2 ? [count - 2, count - 2, count - 1] : [count - 2, count - 1];
    else for (let i = count - count % size; i < count; i++) keep.push(i);
    const vertices = keep.filter(i => i >= 0).map(i => pipeline.vertices.slice((first + i) * STRIDE, (first + i + 1) * STRIDE));
    this.assemble();
    pipeline.flush();
    pipeline.drop(0);
    this.first = 0;
    for (const vertex of vertices) { const at = pipeline.reserve(); pipeline.vertices.set(vertex, at); }
  }

  private assemble(): void {
    const { pipeline, mode, state: { attributes: { polygon }, renderMode } } = this, count = pipeline.vertexCount - this.first;
    if (renderMode !== GL.RENDER) {
      this.collect(count);
      pipeline.drop(this.first);
    } else if (!isPolygonMode(mode)) {
      if (mode === GL.POINTS) this.points(Array.from({ length: count }, (_, i) => i));
      else this.lines(linesOf(mode, count));
    } else if (polygon.frontMode === GL.FILL && polygon.backMode === GL.FILL) this.fill(mode, count);
    else this.outline(polygonsOf(mode, count));
  }

  /** Triangles of polygons; the vertex whose colour counts with flat shading is the last of each */
  private fill(mode: number, count: number): void {
    if (count < 3) { this.pipeline.drop(this.first); return; }
    const { pipeline } = this, f = this.first = pipeline.start(KIND_POLYGON, this.first);
    const triangle = (a: number, b: number, c: number): void => { pipeline.index(f + a); pipeline.index(f + b); pipeline.index(f + c); };
    switch (mode) {
      case GL.TRIANGLES: for (let i = 0; i + 2 < count; i += 3) triangle(i, i + 1, i + 2); break;
      case GL.TRIANGLE_STRIP: for (let i = 0; i + 2 < count; i++) { if (i & 1) triangle(i + 1, i, i + 2); else triangle(i, i + 1, i + 2); } break;
      case GL.TRIANGLE_FAN: for (let i = 1; i + 1 < count; i++) triangle(0, i, i + 1); break;
      case GL.QUADS: for (let i = 0; i + 3 < count; i += 4) { triangle(i, i + 1, i + 3); triangle(i + 1, i + 2, i + 3); } break;
      case GL.QUAD_STRIP: for (let i = 0; i + 3 < count; i += 2) { triangle(i, i + 1, i + 3); triangle(i + 2, i, i + 3); } break;
      case GL.POLYGON: for (let i = 1; i + 1 < count; i++) triangle(i, i + 1, 0); break;
    }
  }

  private points(places: number[]): void {
    if (!places.length) return;
    const f = this.first = this.pipeline.start(KIND_POINT, this.first);
    for (const i of places) this.pipeline.index(f + i);
  }

  private clip(i: number): number[] {
    const at = (this.first + i) * STRIDE;
    return transform(this.pipeline.toClip, this.pipeline.vertices.subarray(at, at + 4));
  }

  private lines(ends: { from: number; to: number; first: boolean }[]): void {
    const { pipeline, state: { attributes: { line, viewport }, caps } } = this, width = Math.max(1, Math.round(line.width));
    if (!ends.length) { pipeline.drop(this.first); return; }
    if (width === 1 && !caps.has(GL.LINE_STIPPLE)) {
      const f = this.first = pipeline.start(KIND_LINE, this.first);
      for (const { from, to } of ends) { pipeline.index(f + from); pipeline.index(f + to); }
      return;
    }
    // A wide or stippled line becomes a rectangle, which is wide in the direction that the line goes least in
    this.first = pipeline.start(KIND_WIDE_LINE, this.first);
    for (const { from, to, first } of ends) {
      const [a, b] = [this.clip(from), this.clip(to)].map(([x, y, , w]) => [x / Math.max(w, MIN_W) * viewport.width / 2, y / Math.max(w, MIN_W) * viewport.height / 2]);
      const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]), across = dx >= dy ? [0, width] : [width, 0], start = first ? 0 : this.stipple;
      this.stipple = start + Math.max(dx, dy);
      const corners = [[from, 1, start], [from, -1, start], [to, 1, this.stipple], [to, -1, this.stipple]].map(([i, side, place]) => {
        const at = pipeline.reserve(), v = pipeline.vertices, source = (this.first + i) * STRIDE;
        v.copyWithin(at, source, source + STRIDE);
        v[at + OFFSET] = across[0] * side / 2;
        v[at + OFFSET + 1] = across[1] * side / 2;
        v[at + OFFSET + 2] = place;
        return at / STRIDE;
      });
      pipeline.add(corners[0], corners[1], corners[2], corners[1], corners[2], corners[3]);
    }
  }

  /** Whether the front of a polygon is seen */
  private isFront(corners: number[]): boolean {
    const points = corners.map(i => this.clip(i));
    let area = 0;
    for (let i = 1; i + 1 < points.length; i++) {
      const [[ax, ay, , aw], [bx, by, , bw], [cx, cy, , cw]] = [points[0], points[i], points[i + 1]];
      area += ax * (by * cw - bw * cy) - ay * (bx * cw - bw * cx) + aw * (bx * cy - by * cx);
    }
    return area > 0 === (this.state.attributes.polygon.frontFace === GL.CCW);
  }
  private isCulled(front: boolean): boolean {
    const { cullMode } = this.state.attributes.polygon;
    return this.state.caps.has(GL.CULL_FACE) && (cullMode === GL.FRONT_AND_BACK || (cullMode === GL.FRONT) === front);
  }

  /** glPolygonMode: polygons as lines or points */
  private outline(polygons: { corners: number[]; provoking: number }[]): void {
    const { pipeline, state: { attributes: { polygon } } } = this;
    const isEdge = (i: number): boolean => pipeline.vertices[(this.first + i) * STRIDE + EDGE] !== 0;
    const wanted = polygons.map(({ corners }) => {
      const front = this.isFront(corners);
      return { corners, mode: this.isCulled(front) ? 0 : front ? polygon.frontMode : polygon.backMode };
    });
    const filled = wanted.filter(({ mode }) => mode === GL.FILL);
    if (filled.length) {
      const f = this.first = pipeline.start(KIND_POLYGON, this.first);
      for (const { corners } of filled) for (let i = 1; i + 1 < corners.length; i++) pipeline.add(f + corners[0], f + corners[i], f + corners[i + 1]);
    }
    const edges = wanted.filter(({ mode }) => mode === GL.LINE).flatMap(({ corners }) => corners.map((from, i) => ({ from, to: corners[(i + 1) % corners.length], first: !i })).filter(({ from }) => isEdge(from)));
    if (edges.length) this.lines(edges);
    const points = wanted.filter(({ mode }) => mode === GL.POINT).flatMap(({ corners }) => corners.filter(isEdge));
    if (points.length) this.points(points);
  }

  /** In the modes of glRenderMode that draw nothing */
  private collect(count: number): void {
    const { mode, hits, pipeline, state: { attributes: { polygon } } } = this;
    const vertex = (i: number): Float32Array => pipeline.vertices.slice((this.first + i) * STRIDE, (this.first + i + 1) * STRIDE);
    const line = (from: number, to: number, first: boolean): void => hits.line(vertex(from), vertex(to), first);
    if (mode === GL.POINTS) for (let i = 0; i < count; i++) hits.point(vertex(i));
    else if (!isPolygonMode(mode)) for (const { from, to, first } of linesOf(mode, count)) line(from, to, first);
    else {
      for (const { corners } of polygonsOf(mode, count)) {
        const front = this.isFront(corners), shown = front ? polygon.frontMode : polygon.backMode;
        if (this.isCulled(front)) continue;
        if (shown === GL.FILL) hits.polygon(corners.map(vertex), front);
        else if (shown === GL.LINE) corners.forEach((from, i) => line(from, corners[(i + 1) % corners.length], !i));
        else for (const i of corners) hits.point(vertex(i));
      }
    }
  }
}
