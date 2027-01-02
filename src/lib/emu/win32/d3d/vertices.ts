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

/** Where the parts of a vertex are; 0 for those it does not have */
export interface VertexLayout {
  stride: number; transformed: boolean; normal: number; diffuse: number; specular: number; textures: { offset: number; size: number }[];
}

/** Null when the format is not valid */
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
  const normal = take(fvf & FVF.normal, 12);
  take(fvf & FVF.reserved, 4);
  const diffuse = take(fvf & FVF.diffuse, 4), specular = take(fvf & FVF.specular, 4);
  const textures = Array.from({ length: (fvf >> FVF.textureCountShift) & FVF.textureCountMask }, (_, i) => {
    const size = TEXTURE_COORDINATE_SIZES[(fvf >>> (FVF.textureSizeShift + i * 2)) & 3];
    return { offset: take(1, size * 4), size };
  });
  return { stride: offset, transformed, normal, diffuse, specular, textures };
}

/** Vertices as the program has them: a copy of its memory */
export interface VertexBlock { layout: VertexLayout; words: Uint32Array; count: number }

export function readWords(memory: Emulator['memory'], address: number, count: number): Uint32Array {
  const bytes = memory.slice(address, count * 4);
  return new Uint32Array(bytes.byteOffset & 3 ? bytes.slice().buffer : bytes.buffer, bytes.byteOffset & 3 ? 0 : bytes.byteOffset, count);
}
export const readBlock = (memory: Emulator['memory'], address: number, layout: VertexLayout, count: number): VertexBlock =>
  ({ layout, count, words: readWords(memory, address, (count * layout.stride) >> 2) });

/** Vertices ready to be drawn. Each has its position (before the division by w, or that on the screen and the
 *  reciprocal of w), diffuse and specular color with the fog in the highest byte, and pairs of texture coordinates. */
export interface Vertices { transformed: boolean; count: number; sets: number; stride: number; floats: Float32Array; words: Uint32Array }
export const PART = { x: 0, y: 1, z: 2, w: 3, diffuse: 4, specular: 5, textures: 6 };

export function newVertices(transformed: boolean, count: number, sets: number): Vertices {
  const stride = PART.textures + sets * 2, floats = new Float32Array(count * stride);
  return { transformed, count, sets, stride, floats, words: new Uint32Array(floats.buffer) };
}

interface Point { x: number; y: number; z: number; w: number }
/** A vertex before the division by w */
interface ClipVertex extends Vertex { w: number }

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

/** One vertex for the rasterizer, which uses a single texture: that with the coordinates number `set` */
export function vertexAt({ floats, words, stride, sets, transformed }: Vertices, index: number, set: number): ClipVertex {
  const at = index * stride, diffuse = words[at + PART.diffuse], specular = words[at + PART.specular], w = floats[at + PART.w];
  const texture = set < sets ? at + PART.textures + set * 2 : -1;
  return {
    x: floats[at], y: floats[at + 1], z: floats[at + 2], w: transformed ? 1 : w, rhw: transformed ? w : 1,
    r: (diffuse >> 16) & 0xFF, g: (diffuse >> 8) & 0xFF, b: diffuse & 0xFF, a: diffuse >>> 24,
    sr: (specular >> 16) & 0xFF, sg: (specular >> 8) & 0xFF, sb: specular & 0xFF, fog: specular >>> 24,
    u: texture < 0 ? 0 : floats[texture], v: texture < 0 ? 0 : floats[texture + 1],
  };
}

/** Leaves positions on the screen as they are */
const SCREEN: Viewport = { x: 0, y: 0, width: 1, height: -1, clipX: 0, clipY: 0, clipWidth: 1, clipHeight: 1, minZ: 0, maxZ: 1 };

/** Cut off the part of a transformed shape that is behind the viewer */
export function clipOnScreen(polygon: ClipVertex[]): Vertex[] {
  if (polygon.every(({ rhw }) => rhw >= 0)) return polygon;
  return toScreen(polygon.map(v => ({ ...v, x: v.x / v.rhw, y: v.y / v.rhw, z: v.z / v.rhw, w: 1 / v.rhw })), SCREEN);
}

/** Cut off what lies in front of or behind the visible depth, and project the rest */
export function toScreen(polygon: ClipVertex[], viewport: Viewport): Vertex[] {
  const near = (v: ClipVertex): number => v.z - viewport.minZ * v.w, far = (v: ClipVertex): number => viewport.maxZ * v.w - v.z;
  let points = polygon;
  for (const distance of [near, far]) points = cut(points, distance);
  return points.filter(v => v.w > 0).map(v => ({ ...v, ...project(v, viewport) }));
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
