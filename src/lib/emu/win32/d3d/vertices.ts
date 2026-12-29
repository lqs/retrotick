import type { Emulator } from '../../emulator';
import { CLIP, FVF, TEXTURE_COORDINATE_SIZES } from './constants';
import type { Vertex } from './rasterizer';

/** Row vectors times this: 16 numbers, row by row */
export type Matrix = number[];
export const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export const multiply = (a: Matrix, b: Matrix): Matrix => Array.from({ length: 16 }, (_, i) => {
  const row = i & ~3, column = i & 3;
  return a[row] * b[column] + a[row + 1] * b[4 + column] + a[row + 2] * b[8 + column] + a[row + 3] * b[12 + column];
});

const numbers = new DataView(new ArrayBuffer(4));
export const toFloat = (bits: number): number => { numbers.setUint32(0, bits); return numbers.getFloat32(0); };
export const toBits = (value: number): number => { numbers.setFloat32(0, value); return numbers.getUint32(0); };

export interface Viewport {
  x: number; y: number; width: number; height: number;
  clipX: number; clipY: number; clipWidth: number; clipHeight: number; minZ: number; maxZ: number;
}

/** A vertex before the division by w */
interface ClipVertex extends Vertex { w: number }

export interface VertexLayout { stride: number; transformed: boolean; normal: boolean; diffuse: number; specular: number; texture: number }

/** Where the parts of a vertex are; 0 for those it does not have. Null when the format is not valid. */
export function vertexLayout(fvf: number): VertexLayout | null {
  const position = fvf & FVF.position;
  if (!position) return null;
  const transformed = position === FVF.xyzrhw;
  let offset = transformed ? 16 : 12 + (position > FVF.xyzrhw ? ((position - FVF.xyzrhw) >> 1) * 4 : 0);
  const take = (present: number, size: number): number => {
    if (!present) return 0;
    offset += size;
    return offset - size;
  };
  const normal = take(fvf & FVF.normal, 12) > 0;
  take(fvf & FVF.reserved, 4);
  const diffuse = take(fvf & FVF.diffuse, 4), specular = take(fvf & FVF.specular, 4);
  const count = (fvf >> FVF.textureCountShift) & FVF.textureCountMask;
  const texture = count ? offset : 0;
  for (let i = 0; i < count; i++) offset += 4 * TEXTURE_COORDINATE_SIZES[(fvf >>> (FVF.textureSizeShift + i * 2)) & 3];
  return { stride: offset, transformed, normal, diffuse, specular, texture };
}

interface Point { x: number; y: number; z: number; w: number }

export const transform = (m: Matrix, x: number, y: number, z: number): Point => {
  const [tx, ty, tz, w] = [0, 1, 2, 3].map(i => x * m[i] + y * m[4 + i] + z * m[8 + i] + m[12 + i]);
  return { x: tx, y: ty, z: tz, w };
};

/** Divide by w and place in the viewport */
export function project(v: Point, viewport: Viewport): { x: number; y: number; z: number; rhw: number } {
  const rhw = 1 / v.w;
  return {
    rhw,
    x: viewport.x + ((v.x * rhw - viewport.clipX) * viewport.width) / viewport.clipWidth,
    y: viewport.y + ((viewport.clipY - v.y * rhw) * viewport.height) / viewport.clipHeight,
    z: (v.z * rhw - viewport.minZ) / (viewport.maxZ - viewport.minZ),
  };
}

/** Sides of the visible volume that a point is beyond */
export function clipFlags({ x, y, z, w }: Point, viewport: Viewport): number {
  const { clipX, clipY, clipWidth, clipHeight, minZ, maxZ } = viewport;
  return (x < clipX * w ? CLIP.left : 0) | (x > (clipX + clipWidth) * w ? CLIP.right : 0)
    | (y > clipY * w ? CLIP.top : 0) | (y < (clipY - clipHeight) * w ? CLIP.bottom : 0)
    | (z < minZ * w ? CLIP.front : 0) | (z > maxZ * w ? CLIP.back : 0);
}

/** Reads vertices and brings them to the screen */
export class VertexReader {
  constructor(
    private readonly memory: Emulator['memory'], private readonly layout: VertexLayout,
    private readonly matrix: Matrix, private readonly viewport: Viewport, private readonly color: number,
  ) {}

  read(address: number): ClipVertex {
    const { memory, layout } = this;
    const float = (offset: number): number => toFloat(memory.readU32(address + offset));
    const diffuse = layout.diffuse ? memory.readU32(address + layout.diffuse) : this.color;
    const specular = layout.specular ? memory.readU32(address + layout.specular) : 0xFF000000;
    let x = float(0), y = float(4), z = float(8), w = 1, rhw = 1;
    if (layout.transformed) rhw = float(12);
    else ({ x, y, z, w } = transform(this.matrix, x, y, z));
    return {
      x, y, z, w, rhw,
      r: (diffuse >> 16) & 0xFF, g: (diffuse >> 8) & 0xFF, b: diffuse & 0xFF, a: diffuse >>> 24,
      sr: (specular >> 16) & 0xFF, sg: (specular >> 8) & 0xFF, sb: specular & 0xFF, fog: specular >>> 24,
      u: layout.texture ? float(layout.texture) : 0, v: layout.texture ? float(layout.texture + 4) : 0,
    };
  }

  /** Cut off what lies in front of or behind the visible depth, and project the rest */
  toScreen(polygon: ClipVertex[]): Vertex[] {
    if (this.layout.transformed) return polygon;
    const { viewport } = this;
    const near = (v: ClipVertex): number => v.z - viewport.minZ * v.w, far = (v: ClipVertex): number => viewport.maxZ * v.w - v.z;
    let points = polygon;
    for (const distance of [near, far]) points = cut(points, distance);
    return points.filter(v => v.w > 0).map(v => ({ ...v, ...project(v, viewport) }));
  }
}

/** The part of a polygon or line with a distance of 0 or more */
function cut(points: ClipVertex[], distance: (v: ClipVertex) => number): ClipVertex[] {
  if (points.every(point => distance(point) >= 0)) return points;
  const result: ClipVertex[] = [];
  points.forEach((point, i) => {
    const next = points[(i + 1) % points.length], here = distance(point), there = distance(next);
    if (here >= 0) result.push(point);
    if (here >= 0 === there >= 0 || (points.length === 2 && i === 1)) return;
    const t = here / (here - there);
    const between = { ...point };
    for (const key of Object.keys(point) as (keyof ClipVertex)[]) between[key] = point[key] + (next[key] - point[key]) * t;
    result.push(between);
  });
  return result;
}
