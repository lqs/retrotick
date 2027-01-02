import type { ComMethods } from '../com-object';
import { DDERR_INVALIDPARAMS } from '../ddraw/constants';
import type { Context } from '../ddraw/context';
import { CLIP, D3DERR_INVALIDVERTEXTYPE, D3DERR_NOVIEWPORTS, D3D_OK } from './constants';
import type { Device } from './device';
import { draw } from './drawing';
import type { D3DObjects } from './objects';
import { transformOf } from './process-vertices';
import { readBlock, readWords, toFloat, vertexLayout, type VertexBlock, type VertexLayout } from './vertices';

/** Vertices given one by one between Begin and End */
export interface Immediate { primitive: number; layout: VertexLayout; flags: number; vertices: Uint32Array[]; fixed: VertexBlock | null; indices: number[] }

const STRIDED_PART = 8; // an address and a stride
const TEXTURES_PART = 4;
/** D3DSTATUS_CLIPINTERSECTION* and D3DSTATUS_CLIPUNION*: wholly outside of a plane, or only partly inside */
const INTERSECTION_SHIFT = 12, UNION_SHIFT = 0;

/** The methods of IDirect3DDevice3 that draw */
export function drawingMethods(ctx: Context, objects: D3DObjects, get: () => Device): ComMethods {
  const { emu } = ctx, { memory } = emu;
  const arg = (index: number): number => emu.readArg(index);
  const indicesAt = (address: number, count: number): Uint16Array => {
    const bytes = memory.slice(address, count * 2).slice();
    return new Uint16Array(bytes.buffer, 0, count);
  };
  const drawFrom = (primitive: number, fvf: number, address: number, count: number, indices: Uint16Array | null, flags: number): number => {
    const layout = vertexLayout(fvf);
    if (!layout) return D3DERR_INVALIDVERTEXTYPE;
    return draw(ctx, objects, get(), primitive, readBlock(memory, address, layout, count), indices, flags);
  };

  /** Put together vertices whose parts lie in places of their own */
  const gather = (layout: VertexLayout, parts: number, count: number): VertexBlock => {
    const stride = layout.stride >> 2, words = new Uint32Array(count * stride);
    const put = (part: number, offset: number, size: number): void => {
      const address = memory.readU32(parts + part * STRIDED_PART), step = memory.readU32(parts + part * STRIDED_PART + 4);
      if (address) for (let i = 0; i < count; i++) words.set(readWords(memory, address + i * step, size), i * stride + (offset >> 2));
    };
    put(0, 0, layout.transformed ? 4 : 3);
    for (const [part, offset, size] of [[1, layout.normal, 3], [2, layout.diffuse, 1], [3, layout.specular, 1]]) if (offset) put(part, offset, size);
    layout.textures.forEach(({ offset, size }, i) => put(TEXTURES_PART + i, offset, size));
    return { layout, words, count };
  };
  const drawStrided = (indexed: boolean): number => { // (this, primitive, format, data, count[, indices, indexCount], flags)
    const layout = vertexLayout(arg(2));
    if (!layout) return D3DERR_INVALIDVERTEXTYPE;
    return draw(ctx, objects, get(), arg(1), gather(layout, arg(3), arg(4)), indexed ? indicesAt(arg(5), arg(6)) : null, arg(indexed ? 7 : 5));
  };

  const begin = (fvf: number, flags: number, vertices: number, count: number): number => {
    const layout = vertexLayout(fvf);
    if (!layout) return D3DERR_INVALIDVERTEXTYPE;
    get().immediate = { primitive: arg(1), layout, flags, vertices: [], fixed: vertices ? readBlock(memory, vertices, layout, count) : null, indices: [] };
    return D3D_OK;
  };

  return {
    16: () => begin(arg(2), arg(3), 0, 0), // Begin(this, primitive, format, flags)
    17: () => begin(arg(2), arg(5), arg(3), arg(4)), // BeginIndexed(this, primitive, format, vertices, count, flags)
    18: () => { // Vertex(this, vertex)
      const { immediate } = get();
      if (!immediate) return DDERR_INVALIDPARAMS;
      immediate.vertices.push(readWords(memory, arg(1), immediate.layout.stride >> 2).slice());
      return D3D_OK;
    },
    19: () => { // Index(this, index)
      get().immediate?.indices.push(arg(1) & 0xFFFF);
      return get().immediate ? D3D_OK : DDERR_INVALIDPARAMS;
    },
    20: () => { // End(this, flags)
      const device = get(), { immediate } = device;
      if (!immediate) return DDERR_INVALIDPARAMS;
      device.immediate = null;
      const { primitive, layout, flags, vertices, fixed, indices } = immediate;
      if (fixed) return draw(ctx, objects, device, primitive, fixed, Uint16Array.from(indices), flags);
      const words = new Uint32Array((vertices.length * layout.stride) >> 2);
      vertices.forEach((vertex, i) => words.set(vertex, (i * layout.stride) >> 2));
      return draw(ctx, objects, device, primitive, { layout, words, count: vertices.length }, null, flags);
    },
    28: () => drawFrom(arg(1), arg(2), arg(3), arg(4), null, arg(5)), // DrawPrimitive(this, primitive, format, vertices, count, flags)
    // DrawIndexedPrimitive(this, primitive, format, vertices, count, indices, indexCount, flags)
    29: () => drawFrom(arg(1), arg(2), arg(3), arg(4), indicesAt(arg(5), arg(6)), arg(7)),
    32: () => drawStrided(false),
    33: () => drawStrided(true),
    34: () => { // DrawPrimitiveVB(this, primitive, buffer, start, count, flags)
      const buffer = objects.vertexBuffers.get(arg(2)), stride = buffer && vertexLayout(buffer.fvf)?.stride;
      if (!buffer || !stride || arg(3) + arg(4) > buffer.count) return DDERR_INVALIDPARAMS;
      return drawFrom(arg(1), buffer.fvf, buffer.address + arg(3) * stride, arg(4), null, arg(5));
    },
    35: () => { // DrawIndexedPrimitiveVB(this, primitive, buffer, indices, count, flags)
      const buffer = objects.vertexBuffers.get(arg(2));
      if (!buffer) return DDERR_INVALIDPARAMS;
      const indices = indicesAt(arg(3), arg(4)), last = indices.reduce((most, index) => Math.max(most, index), -1);
      return drawFrom(arg(1), buffer.fvf, buffer.address, Math.min(buffer.count, last + 1), indices, arg(5));
    },
    36: () => { // ComputeSphereVisibility(this, centers, radii, count, flags, result)
      const device = get(), area = objects.viewports.get(device.current)?.area, m = transformOf(device), count = arg(3);
      if (!area) return D3DERR_NOVIEWPORTS;
      // Planes of the visible volume in model coordinates, facing inward
      const row = (weights: number[]): number[] => [0, 1, 2, 3].map(i => weights.reduce((sum, weight, k) => sum + weight * m[i * 4 + k], 0));
      const planes: [number, number[]][] = [
        [CLIP.left, row([1, 0, 0, -area.clipX])], [CLIP.right, row([-1, 0, 0, area.clipX + area.clipWidth])],
        [CLIP.top, row([0, -1, 0, area.clipY])], [CLIP.bottom, row([0, 1, 0, area.clipHeight - area.clipY])],
        [CLIP.front, row([0, 0, 1, -area.minZ])], [CLIP.back, row([0, 0, -1, area.maxZ])],
      ];
      for (let i = 0; i < count; i++) {
        const [x, y, z] = [0, 4, 8].map(offset => toFloat(memory.readU32(arg(1) + i * 12 + offset))), radius = toFloat(memory.readU32(arg(2) + i * 4));
        let status = 0;
        for (const [flag, [a, b, c, d]] of planes) {
          const distance = (a * x + b * y + c * z + d) / (Math.hypot(a, b, c) || 1);
          if (distance < -radius) status |= (flag << INTERSECTION_SHIFT) | (flag << UNION_SHIFT); else if (distance < radius) status |= flag << UNION_SHIFT;
        }
        memory.writeU32(arg(5) + i * 4, status);
      }
      return D3D_OK;
    },
  };
}
