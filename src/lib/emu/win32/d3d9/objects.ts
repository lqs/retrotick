import { ComClass } from '../com-class';
import type { ComMethods } from '../com-object';
import { E_NOINTERFACE } from '../ddraw/constants';
import { D3DERR_INVALIDCALL, D3DERR_NOTFOUND, D3DRTYPE, D3D_OK, S_FALSE } from './constants';
import type { Device } from './device';
import type { Shader, StateBlock } from './device-state';
import type { Counted, GpuBuffer, Level, Surface, Texture } from './resources';
import { writeElements, type VertexLayout } from './vertex-format';

const RESOURCE_ARGS = [3, 1, 1, 2, 5, 4, 2, 2, 1, 1, 1];
const BASE_TEXTURE_ARGS = [...RESOURCE_ARGS, 2, 1, 1, 2, 1, 1];
const FILTER_LINEAR = 2, VERTEX_DATA = 100;

export const QueryType = { event: 8, occlusion: 9 } as const;
const ISSUE_BEGIN = 2;
/** Pixels reported for something visible, as WebGL tells only that it is */
const VISIBLE_PIXELS = 0x10000;
export interface Query extends Counted { type: number; gl: WebGLQuery | null; state: 'new' | 'begun' | 'ended' }

export interface ObjectClasses {
  surface: ComClass<Surface>; texture: ComClass<Texture>; cube: ComClass<Texture>; volume: ComClass<Texture>;
  vertexBuffer: ComClass<GpuBuffer>; indexBuffer: ComClass<GpuBuffer>; layout: ComClass<VertexLayout>;
  vertexShader: ComClass<Shader>; pixelShader: ComClass<Shader>; query: ComClass<Query>; block: ComClass<StateBlock>;
}

export function objectClasses(device: Device): ObjectClasses {
  const { emu } = device, { memory } = emu;
  const args = (...indices: number[]): number[] => indices.map(i => emu.readArg(i));
  const write = (address: number, values: number[]): number => {
    if (!address) return D3DERR_INVALIDCALL;
    values.forEach((value, i) => memory.writeU32(address + i * 4, value));
    return D3D_OK;
  };
  /** Methods of IUnknown, and GetDevice, which all objects have */
  const common = (get: () => Counted): ComMethods => ({
    0: () => { if (emu.readArg(2)) memory.writeU32(emu.readArg(2), 0); return E_NOINTERFACE; },
    1: () => device.addReference(get()),
    2: () => device.release(get()),
    3: () => { device.references++; return write(emu.readArg(1), [device.address]); },
  });
  const resource = (get: () => Counted, type: number): ComMethods => ({
    ...common(get), 5: () => D3DERR_NOTFOUND, 6: () => D3DERR_NOTFOUND, 7: () => 0, 8: () => 0, 9: () => 0, 10: () => type,
  });

  /** Lock an area given as a RECT or, for volumes, as a D3DBOX */
  const lock = (texture: Texture, level: Level | undefined, out: number, area: number, flags: number, surface: Surface | null): number => {
    if (!level || !out) return D3DERR_INVALIDCALL;
    if (surface) device.fetch(surface);
    const [left, top, , bottom, front] = area ? [0, 4, 8, 12, 16].map((offset, i) => (i < 4 || !surface ? memory.readU32(area + offset) : 0)) : [0, 0, 0, level.height, 0];
    const address = texture.lock(emu, device.pool, level, flags, { left, top, bottom, front });
    if (address === null) return D3DERR_INVALIDCALL;
    const [row, slice] = texture.pitches(level);
    return write(out, surface ? [row, address] : [row, slice, address]);
  };
  const unlock = (texture: Texture, level: Level | undefined): number => {
    if (!level) return D3DERR_INVALIDCALL;
    texture.unlock(emu, device.pool, level);
    return D3D_OK;
  };
  const describe = (texture: Texture, level: Level | undefined, type: number, out: number): number => {
    if (!level) return D3DERR_INVALIDCALL;
    const { format, usage, pool, kind } = texture.description;
    return write(out, [format, type, usage, pool, ...(kind === 'volume' ? [level.width, level.height, level.depth] : [0, 0, level.width, level.height])]);
  };
  const baseTexture = (get: () => Texture, type: number): ComMethods => ({
    ...resource(get, type), 11: () => 0, 12: () => 0, 13: () => get().levelCount, 14: () => D3D_OK, 15: () => FILTER_LINEAR, 16: () => D3D_OK,
    17: () => describe(get(), get().level(0, emu.readArg(1)), type === D3DRTYPE.volumeTexture ? D3DRTYPE.volume : D3DRTYPE.surface, emu.readArg(2)),
    21: () => D3D_OK,
  });
  const giveSurface = (texture: Texture, face: number, index: number, out: number): number => {
    if (!texture.level(face, index) || !out) return D3DERR_INVALIDCALL;
    texture.references++;
    return write(out, [device.surfaceOf(texture, face, index).address]);
  };

  const flat = (get: () => Texture): ComMethods => ({
    ...baseTexture(get, D3DRTYPE.texture),
    18: () => giveSurface(get(), 0, emu.readArg(1), emu.readArg(2)),
    19: () => { const [index, out, rect, flags] = args(1, 2, 3, 4), t = get(), level = t.level(0, index); return lock(t, level, out, rect, flags, level ? device.surfaceOf(t, 0, index) : null); },
    20: () => unlock(get(), get().level(0, emu.readArg(1))),
  });
  const cube = (get: () => Texture): ComMethods => ({
    ...baseTexture(get, D3DRTYPE.cubeTexture),
    18: () => giveSurface(get(), emu.readArg(1), emu.readArg(2), emu.readArg(3)),
    19: () => { const [face, index, out, rect, flags] = args(1, 2, 3, 4, 5), t = get(), level = t.level(face, index); return lock(t, level, out, rect, flags, level ? device.surfaceOf(t, face, index) : null); },
    20: () => unlock(get(), get().level(emu.readArg(1), emu.readArg(2))),
  });
  const volume = (get: () => Texture): ComMethods => ({
    ...baseTexture(get, D3DRTYPE.volumeTexture),
    18: () => D3DERR_INVALIDCALL, // GetVolumeLevel
    19: () => { const [index, out, box, flags] = args(1, 2, 3, 4); return lock(get(), get().level(0, index), out, box, flags, null); },
    20: () => unlock(get(), get().level(0, emu.readArg(1))),
  });
  const surface = (get: () => Surface): ComMethods => ({
    ...resource(() => get().texture, D3DRTYPE.surface),
    11: () => { // GetContainer(this, interface, object)
      const { texture } = get();
      if (texture.standalone) return write(emu.readArg(2), [0]) || E_NOINTERFACE;
      texture.references++;
      return write(emu.readArg(2), [texture.address]);
    },
    12: () => describe(get().texture, get().level, D3DRTYPE.surface, emu.readArg(1)),
    13: () => { const [out, rect, flags] = args(1, 2, 3); return lock(get().texture, get().level, out, rect, flags, get()); },
    14: () => unlock(get().texture, get().level),
    15: () => D3DERR_INVALIDCALL, 16: () => D3DERR_INVALIDCALL, // GetDC, ReleaseDC
  });
  const buffer = (get: () => GpuBuffer): ComMethods => {
    const type = (): number => (get().isIndex ? D3DRTYPE.indexBuffer : D3DRTYPE.vertexBuffer);
    return {
      ...resource(get, 0), 10: type,
      11: () => { const [offset, size, out, flags] = args(1, 2, 3, 4); return out ? write(out, [get().lock(offset, size, flags)]) : D3DERR_INVALIDCALL; },
      12: () => { get().unlock(); return D3D_OK; },
      13: () => {
        const { isIndex, format, usage, memoryPool, size } = get();
        return write(emu.readArg(1), isIndex ? [format, type(), usage, memoryPool, size] : [VERTEX_DATA, type(), usage, memoryPool, size, format]);
      },
    };
  };
  const shader = (get: () => Shader): ComMethods => ({
    ...common(get),
    4: () => { // GetFunction(this, data, size)
      const [data, size] = args(1, 2);
      if (!size) return D3DERR_INVALIDCALL;
      if (data) memory.copyFrom(data, get().tokens);
      return write(size, [get().tokens.length]);
    },
  });
  const layout = (get: () => VertexLayout): ComMethods => ({
    ...common(get),
    4: () => { // GetDeclaration(this, elements, count)
      const [out, count] = args(1, 2), { elements } = get();
      if (out) writeElements(memory, out, elements);
      return write(count, [elements.length + 1]);
    },
  });
  const block = (get: () => StateBlock): ComMethods => ({
    ...common(get),
    4: () => { get().capture(device.state); return D3D_OK; },
    5: () => { get().apply((kind, index, value) => { if (value !== undefined) device.write(kind, index, value); }); return D3D_OK; },
  });

  return {
    surface: new ComClass(emu, 'IDirect3DSurface9', [...RESOURCE_ARGS, 3, 2, 4, 1, 2, 2], surface),
    texture: new ComClass(emu, 'IDirect3DTexture9', [...BASE_TEXTURE_ARGS, 3, 3, 5, 2, 2], flat),
    cube: new ComClass(emu, 'IDirect3DCubeTexture9', [...BASE_TEXTURE_ARGS, 3, 4, 6, 3, 3], cube),
    volume: new ComClass(emu, 'IDirect3DVolumeTexture9', [...BASE_TEXTURE_ARGS, 3, 3, 5, 2, 2], volume),
    vertexBuffer: new ComClass(emu, 'IDirect3DVertexBuffer9', [...RESOURCE_ARGS, 5, 1, 2], buffer),
    indexBuffer: new ComClass(emu, 'IDirect3DIndexBuffer9', [...RESOURCE_ARGS, 5, 1, 2], buffer),
    layout: new ComClass(emu, 'IDirect3DVertexDeclaration9', [3, 1, 1, 2, 3], layout),
    vertexShader: new ComClass(emu, 'IDirect3DVertexShader9', [3, 1, 1, 2, 3], shader),
    pixelShader: new ComClass(emu, 'IDirect3DPixelShader9', [3, 1, 1, 2, 3], shader),
    query: new ComClass(emu, 'IDirect3DQuery9', [3, 1, 1, 2, 1, 1, 2, 4], get => ({ ...common(get), ...queryMethods(device, get) })),
    block: new ComClass(emu, 'IDirect3DStateBlock9', [3, 1, 1, 2, 1, 1], block),
  };
}

function queryMethods(device: Device, get: () => Query): ComMethods {
  const { emu, renderer: { gl } } = device, SIZE = 4;
  let active: Query | null = null;
  return {
    4: () => get().type, 5: () => SIZE,
    6: () => { // Issue(this, flags)
      const query = get();
      if (query.type === QueryType.occlusion) {
        query.gl ??= gl.createQuery()!;
        if (active) { gl.endQuery(gl.ANY_SAMPLES_PASSED); active.state = 'ended'; active = null; }
        if (emu.readArg(1) & ISSUE_BEGIN) { gl.beginQuery(gl.ANY_SAMPLES_PASSED, query.gl); active = query; }
      }
      query.state = emu.readArg(1) & ISSUE_BEGIN ? 'begun' : 'ended';
      return D3D_OK;
    },
    7: () => { // GetData(this, data, size, flags)
      const query = get(), data = emu.readArg(1);
      if (query.state === 'begun') return D3DERR_INVALIDCALL;
      let value = 1;
      if (query.type === QueryType.occlusion && query.gl) {
        if (!gl.getQueryParameter(query.gl, gl.QUERY_RESULT_AVAILABLE)) { gl.flush(); emu.frameYielded = true; return S_FALSE; }
        value = gl.getQueryParameter(query.gl, gl.QUERY_RESULT) ? VISIBLE_PIXELS : 0;
      }
      if (data && emu.readArg(2) >= SIZE) emu.memory.writeU32(data, value);
      return D3D_OK;
    },
  };
}
export const isKnownQuery = (type: number): boolean => type === QueryType.event || type === QueryType.occlusion;
