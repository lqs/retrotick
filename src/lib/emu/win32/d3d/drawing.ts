import { DDERR_INVALIDPARAMS, DDSCAPS_ZBUFFER } from '../ddraw/constants';
import { beforeAccess, pixelsChanged, type Context, type Surface } from '../ddraw/context';
import { boundsOf, intersect, isEmpty, type Rect } from '../ddraw/pixels';
import { presentSurface } from '../ddraw/surface';
import {
  BLEND, CLEAR, COMPARE, CULL, D3DERR_NOVIEWPORTS, D3D_OK, FILL, FILTER_LINEAR, PRIMITIVE, RENDER_STATE as RS, SHADE_FLAT, STAGE_STATE as TS, TEXTURE_OP,
} from './constants';
import type { Device } from './device';
import type { D3DObjects } from './objects';
import { processVertices } from './process-vertices';
import { Rasterizer, type Shading, type Vertex } from './rasterizer';
import { texelsOf } from './texture';
import { clipOnScreen, toScreen, vertexAt, type VertexBlock, type Viewport } from './vertices';

export const FULL_CLIP = { clipX: -1, clipY: 1, clipWidth: 2, clipHeight: 2, minZ: 0, maxZ: 1 };
const PLAIN: Shading = {
  texture: null, addressU: 1, addressV: 1, borderColor: 0, linear: false, perspective: false,
  colorOp: TEXTURE_OP.disable, colorArg1: 0, colorArg2: 0, alphaOp: TEXTURE_OP.disable, alphaArg1: 0, alphaArg2: 0, factor: 0,
  flat: false, specular: false, fog: null, cull: CULL.none, alphaFunc: COMPARE.always, alphaRef: 0, blend: null, depth: null,
};

export const depthOf = (target: Surface): Surface | undefined => target.attached.find(s => s.caps & DDSCAPS_ZBUFFER);

/** Points, lines or triangles by the numbers of their vertices. The first vertex of each gives the color of flat shading. */
export interface Shapes { corners: 1 | 2 | 3; list: number[] }

export function shapesOf(primitive: number, count: number, indices: Uint16Array | null, fill: number): Shapes | null {
  const list: number[] = [], at = indices ? (i: number): number => indices[i] : (i: number): number => i;
  const add = (...corners: number[]): void => { for (const i of corners) list.push(at(i)); };
  switch (primitive) {
    case PRIMITIVE.points: for (let i = 0; i < count; i++) add(i); return { corners: 1, list };
    case PRIMITIVE.lines: for (let i = 0; i + 1 < count; i += 2) add(i, i + 1); return { corners: 2, list };
    case PRIMITIVE.lineStrip: for (let i = 0; i + 1 < count; i++) add(i, i + 1); return { corners: 2, list };
    case PRIMITIVE.triangles: for (let i = 0; i + 2 < count; i += 3) add(i, i + 1, i + 2); break;
    case PRIMITIVE.strip: for (let i = 0; i + 2 < count; i++) if (i & 1) add(i, i + 2, i + 1); else add(i, i + 1, i + 2); break;
    case PRIMITIVE.fan: for (let i = 1; i + 1 < count; i++) add(i, i + 1, 0); break;
    default: return null;
  }
  if (fill === FILL.point) return { corners: 1, list };
  if (fill !== FILL.wireframe) return { corners: 3, list };
  const edges: number[] = [];
  for (let i = 0; i < list.length; i += 3) edges.push(list[i], list[i + 1], list[i + 1], list[i + 2], list[i + 2], list[i]);
  return { corners: 2, list: edges };
}

/** Draw `block`, or those of its vertices that `indices` name */
export function draw(ctx: Context, objects: D3DObjects, device: Device, primitive: number, block: VertexBlock, indices: Uint16Array | null, flags: number): number {
  const { target } = device, area = objects.viewports.get(device.current)?.area;
  if (!block.layout.transformed && !area) return D3DERR_NOVIEWPORTS;
  const viewport: Viewport = area ?? { ...FULL_CLIP, x: 0, y: 0, width: target.width, height: target.height };
  const clip = intersect(boundsOf(target), {
    left: viewport.x, top: viewport.y, right: viewport.x + viewport.width, bottom: viewport.y + viewport.height,
  });
  const shapes = shapesOf(primitive, indices ? indices.length : block.count, indices, device.renderStates.get(RS.fillMode) ?? FILL.solid);
  if (!shapes) return DDERR_INVALIDPARAMS;
  if (!shapes.list.length || isEmpty(clip)) return D3D_OK;
  const vertices = processVertices(objects, device, block, flags);

  const gpu = objects.gpu();
  if (gpu) {
    gpu.batch.add(device, vertices, viewport, clip, shapes);
    return D3D_OK;
  }
  const shading = shadingOf(ctx, device), set = (device.stages[0].get(TS.coordinates) ?? 0) & 0xFFFF;
  beforeAccess(ctx, target);
  const rasterizer = new Rasterizer(ctx.emu.memory, target, clip, shading);
  const read = Array.from({ length: vertices.count }, (_, i) => vertexAt(vertices, i, set));
  for (let i = 0; i < shapes.list.length; i += shapes.corners) {
    const corners = Array.from({ length: shapes.corners }, (_, k) => read[shapes.list[i + k]]);
    if (corners.includes(undefined!)) continue; // an index beyond the vertices
    const shape = shapes.corners === 1 ? [corners[0], corners[0]] : corners;
    const points: Vertex[] = vertices.transformed ? clipOnScreen(shape) : toScreen(shape, viewport);
    if (shapes.corners === 3) for (let k = 2; k < points.length; k++) rasterizer.triangle(points[0], points[k - 1], points[k]);
    else if (points.length) rasterizer.line(points[0], points[shapes.corners === 1 ? 0 : 1] ?? points[0]);
  }
  changed(ctx, target);
  return D3D_OK;
}

function changed(ctx: Context, target: Surface): void {
  pixelsChanged(target);
  presentSurface(ctx, target);
}

/** Show what was drawn when the target is the screen itself */
export function finishScene(ctx: Context, objects: D3DObjects, device: Device): void {
  objects.gpu()?.batch.flush();
  if (device.target.isPrimary) presentSurface(ctx, device.target);
}

/** Clear areas of a device's target and of its depth buffer */
export function clearDevice(ctx: Context, objects: D3DObjects, device: Device, areas: Rect[], flags: number, color: number, depth: number, stencil: number): void {
  const { target } = device, buffer = depthOf(target);
  const clips = areas.map(area => intersect(area, boundsOf(target))).filter(area => !isEmpty(area));
  const gpu = objects.gpu();
  if (gpu) {
    gpu.clear(target, buffer, clips, flags, color, depth, stencil);
    if (flags & CLEAR.target) presentSurface(ctx, target);
    return;
  }
  const shading: Shading = {
    ...PLAIN, depth: buffer && flags & CLEAR.depth ? { buffer, func: COMPARE.always, write: true } : null,
    blend: flags & CLEAR.target ? null : { source: BLEND.zero, dest: BLEND.one },
  };
  for (const clip of clips) {
    const rasterizer = new Rasterizer(ctx.emu.memory, target, clip, shading);
    const corner = (x: number, y: number): Vertex => ({
      x, y, z: depth, rhw: 1, r: (color >> 16) & 0xFF, g: (color >> 8) & 0xFF, b: color & 0xFF, a: color >>> 24, sr: 0, sg: 0, sb: 0, fog: 255, u: 0, v: 0,
    });
    const [a, b, c, d] = [corner(clip.left, clip.top), corner(clip.right, clip.top), corner(clip.right, clip.bottom), corner(clip.left, clip.bottom)];
    rasterizer.triangle(a, b, c);
    rasterizer.triangle(a, c, d);
    changed(ctx, target);
  }
}

/** Blend factors, with the two that stand for a pair resolved */
export function blendOf(device: Device): { source: number; dest: number } {
  const source = device.renderStates.get(RS.srcBlend) ?? BLEND.one, dest = device.renderStates.get(RS.destBlend) ?? BLEND.zero;
  if (source === BLEND.bothSrcAlpha) return { source: BLEND.srcAlpha, dest: BLEND.invSrcAlpha };
  if (source === BLEND.bothInvSrcAlpha) return { source: BLEND.invSrcAlpha, dest: BLEND.srcAlpha };
  return { source, dest };
}

function shadingOf(ctx: Context, device: Device): Shading {
  const state = (id: number): number => device.renderStates.get(id) ?? 0;
  const stage = (id: number): number => device.stages[0].get(id) ?? 0;
  const surface = ctx.textures.get(device.textures[0]);
  const texture = surface ? texelsOf(ctx, surface, state(RS.colorKey) !== 0) : null;
  const buffer = depthOf(device.target);
  const borderColor = stage(TS.borderColor);
  return {
    texture, addressU: stage(TS.addressU), addressV: stage(TS.addressV),
    borderColor: ((borderColor & 0xFF00FF00) | ((borderColor >> 16) & 0xFF) | ((borderColor & 0xFF) << 16)) >>> 0,
    linear: stage(TS.magFilter) === FILTER_LINEAR, perspective: state(RS.perspective) !== 0,
    colorOp: stage(TS.colorOp), colorArg1: stage(TS.colorArg1), colorArg2: stage(TS.colorArg2),
    alphaOp: stage(TS.alphaOp), alphaArg1: stage(TS.alphaArg1), alphaArg2: stage(TS.alphaArg2),
    factor: state(RS.textureFactor), flat: state(RS.shadeMode) === SHADE_FLAT, specular: state(RS.specular) !== 0,
    fog: state(RS.fogEnable) && !state(RS.fogTableMode) ? state(RS.fogColor) : null, cull: state(RS.cullMode),
    alphaFunc: state(RS.alphaTest) ? state(RS.alphaFunc) : COMPARE.always, alphaRef: state(RS.alphaRef) & 0xFF,
    blend: state(RS.alphaBlend) ? blendOf(device) : null,
    depth: buffer && state(RS.zEnable) ? { buffer, func: state(RS.zFunc), write: state(RS.zWrite) !== 0 } : null,
  };
}
