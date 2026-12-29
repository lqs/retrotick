import type { ComMethods } from '../com-object';
import {
  D3DERR_INVALIDCALL, D3DERR_NOTAVAILABLE, D3DPOOL, D3DUSAGE_DEPTHSTENCIL, D3DUSAGE_RENDERTARGET, D3D_OK,
} from './constants';
import type { Device } from './device';
import type { Rectangle } from './device-state';
import { DEPTH_FORMATS, FORMATS } from './formats';
import { isKnownQuery, type Query } from './objects';
import { GpuBuffer, Texture, type Level, type Surface, type TextureDescription } from './resources';

const MAX_EXTENT = 4096;
const FILTER_LINEAR = 2;

/** Methods of IDirect3DDevice9 that create resources and copy between them */
export function resourceMethods(device: Device): ComMethods {
  const { emu, classes } = device, { memory } = emu;
  const args = (...indices: number[]): number[] => indices.map(i => emu.readArg(i));
  const give = (out: number, address: number): number => { memory.writeU32(out, address); return D3D_OK; };

  const createTexture = (kind: TextureDescription['kind'], fields: Omit<TextureDescription, 'kind'>, out: number): number => {
    const { width, height, format, usage } = fields;
    if (!out || !width || !height || width > MAX_EXTENT || height > MAX_EXTENT) return D3DERR_INVALIDCALL;
    if (!FORMATS[format] || (DEPTH_FORMATS.includes(format) && !(usage & D3DUSAGE_DEPTHSTENCIL))) {
      console.warn(`[D3D9] texture format ${format} is not supported`);
      return D3DERR_INVALIDCALL;
    }
    const texture = new Texture({ kind, ...fields });
    texture.address = (kind === 'cube' ? classes.cube : kind === 'volume' ? classes.volume : classes.texture).create(texture);
    return give(out, texture.address);
  };
  const createSurface = (width: number, height: number, format: number, usage: number, pool: number, out: number): number => {
    if (!out || !width || !height || !FORMATS[format]) return D3DERR_INVALIDCALL;
    return give(out, device.createSurface(width, height, format, usage, pool, 1).address);
  };
  const createBuffer = (isIndex: boolean) => (): number => {
    const [size, usage, format, pool, out] = args(1, 2, 3, 4, 5);
    if (!size || !out) return D3DERR_INVALIDCALL;
    const buffer = new GpuBuffer(device.pool, size, usage, format, pool, isIndex);
    buffer.address = (isIndex ? classes.indexBuffer : classes.vertexBuffer).create(buffer);
    return give(out, buffer.address);
  };

  const whole = ({ level }: Surface): Rectangle => ({ x: 0, y: 0, width: level.width, height: level.height });
  const rectangle = (address: number, surface: Surface): Rectangle => {
    if (!address) return whole(surface);
    const [left, top, right, bottom] = [0, 4, 8, 12].map(offset => memory.readU32(address + offset) | 0);
    return { x: left, y: top, width: right - left, height: bottom - top };
  };
  /** Copy an area between the memories of two textures of the same format */
  const copyMemory = (from: Texture, source: Level, area: Rectangle, to: Texture, dest: Level, x: number, y: number): void => {
    const { block, bytes } = from.format, a = from.contents(source), b = to.contents(dest);
    const [fromPitch] = from.pitches(source), [toPitch] = to.pitches(dest);
    const length = Math.ceil(area.width / block) * bytes, rows = Math.ceil(area.height / block), top = Math.floor(y / block);
    for (let row = 0; row < rows; row++) {
      const start = (Math.floor(area.y / block) + row) * fromPitch + Math.floor(area.x / block) * bytes;
      b.set(a.subarray(start, start + length), (top + row) * toPitch + Math.floor(x / block) * bytes);
    }
    to.markDirty(dest, top, top + rows);
  };
  const readTarget = (from: Surface | undefined, to: Surface | undefined): number => {
    if (!from || !to || from.level.width !== to.level.width || from.level.height !== to.level.height || from.texture.format.bytes !== to.texture.format.bytes) return D3DERR_INVALIDCALL;
    device.fetch(from);
    copyMemory(from.texture, from.level, whole(from), to.texture, to.level, 0, 0);
    return D3D_OK;
  };

  return {
    23: () => { // CreateTexture(this, width, height, levels, usage, format, pool, texture, handle)
      const [width, height, levels, usage, format, pool, out] = args(1, 2, 3, 4, 5, 6, 7);
      return createTexture('2d', { width, height, depth: 1, levels, usage, format, pool }, out);
    },
    24: () => { // CreateVolumeTexture(this, width, height, depth, levels, usage, format, pool, texture, handle)
      const [width, height, depth, levels, usage, format, pool, out] = args(1, 2, 3, 4, 5, 6, 7, 8);
      return createTexture('volume', { width, height, depth, levels, usage, format, pool }, out);
    },
    25: () => { // CreateCubeTexture(this, edge, levels, usage, format, pool, texture, handle)
      const [edge, levels, usage, format, pool, out] = args(1, 2, 3, 4, 5, 6);
      return createTexture('cube', { width: edge, height: edge, depth: 1, levels, usage, format, pool }, out);
    },
    26: createBuffer(false), 27: createBuffer(true),
    28: () => { const [w, h, format, , , , out] = args(1, 2, 3, 4, 5, 6, 7); return createSurface(w, h, format, D3DUSAGE_RENDERTARGET, D3DPOOL.default, out); },
    29: () => { const [w, h, format, , , , out] = args(1, 2, 3, 4, 5, 6, 7); return createSurface(w, h, format, D3DUSAGE_DEPTHSTENCIL, D3DPOOL.default, out); },
    30: () => { // UpdateSurface(this, source, rectangle, destination, point)
      const [source, rect, dest, point] = args(1, 2, 3, 4), from = classes.surface.get(source), to = classes.surface.get(dest);
      if (!from || !to || from.texture.description.format !== to.texture.description.format) return D3DERR_INVALIDCALL;
      device.fetch(to);
      copyMemory(from.texture, from.level, rectangle(rect, from), to.texture, to.level, point ? memory.readU32(point) : 0, point ? memory.readU32(point + 4) : 0);
      return D3D_OK;
    },
    31: () => { // UpdateTexture(this, source, destination)
      const [from, to] = args(1, 2).map(address => classes.texture.get(address) ?? classes.cube.get(address) ?? classes.volume.get(address));
      if (!from || !to || from.description.format !== to.description.format) return D3DERR_INVALIDCALL;
      for (let face = 0; face < to.faces; face++) for (let index = 0; index < to.levelCount; index++) {
        const dest = to.level(face, index)!;
        // The source may have larger levels, which are left out
        const source = from.levels.slice(face * from.levelCount, (face + 1) * from.levelCount).find(l => l.width === dest.width && l.height === dest.height);
        if (!source?.data) continue;
        to.contents(dest).set(source.data);
        to.markDirty(dest);
      }
      return D3D_OK;
    },
    32: () => readTarget(classes.surface.get(emu.readArg(1)), classes.surface.get(emu.readArg(2))), // GetRenderTargetData
    33: () => readTarget(device.backBuffer, classes.surface.get(emu.readArg(2))), // GetFrontBufferData
    34: () => { // StretchRect(this, source, rectangle, destination, rectangle, filter)
      const [source, sourceRect, dest, destRect, filter] = args(1, 2, 3, 4, 5), from = classes.surface.get(source), to = classes.surface.get(dest);
      if (!from || !to) return D3DERR_INVALIDCALL;
      if (from.texture.isDepth || to.texture.isDepth) return D3D_OK;
      device.renderer.copy(from, rectangle(sourceRect, from), to, rectangle(destRect, to), filter === FILTER_LINEAR);
      return D3D_OK;
    },
    35: () => { // ColorFill(this, surface, rectangle, color)
      const surface = classes.surface.get(emu.readArg(1));
      if (!surface || surface.texture.format.internal !== 'RGBA8') return D3DERR_INVALIDCALL;
      device.renderer.fill(surface, rectangle(emu.readArg(2), surface), emu.readArg(3));
      return D3D_OK;
    },
    36: () => { const [w, h, format, pool, out] = args(1, 2, 3, 4, 5); return createSurface(w, h, format, 0, pool, out); },
    118: () => { // CreateQuery(this, type, query)
      const [type, out] = args(1, 2);
      if (!isKnownQuery(type)) return D3DERR_NOTAVAILABLE;
      if (!out) return D3D_OK;
      const query: Query = { address: 0, references: 1, holds: 0, type, gl: null, state: 'new' };
      return give(out, query.address = classes.query.create(query));
    },
  };
}
