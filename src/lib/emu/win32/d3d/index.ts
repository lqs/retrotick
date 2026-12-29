import type { ComMethods } from '../com-object';
import { ComClass } from '../com-class';
import { DDERR_INVALIDCAPS, DDERR_INVALIDPARAMS, DDERR_INVALIDPIXELFORMAT, DDERR_NOTFOUND, DDERR_UNSUPPORTED, DDPF_ZBUFFER, DDSCAPS_3DDEVICE, E_NOINTERFACE } from '../ddraw/constants';
import type { Context, DirectDraw } from '../ddraw/context';
import { SIZEOF_DDPIXELFORMAT, writePixelFormat } from '../ddraw/surface-desc';
import { newDeviceDesc } from './caps';
import { D3D_OK, HAL_DEVICE, MMX_DEVICE, RGB_DEVICE } from './constants';
import { DEVICE_ARGS, createDevice, deviceMethods, type Device, type Material, type ViewportObject } from './device';
import { MATERIAL_ARGS, VIEWPORT_ARGS, materialMethods, viewportMethods } from './viewport';
import { vertexLayout } from './vertices';

export interface VertexBuffer { fvf: number; count: number; caps: number; address: number; references: number }

/** The objects that Direct3D methods refer to by address */
export interface D3DObjects {
  viewports: ComClass<ViewportObject>;
  materials: ComClass<Material>;
  vertexBuffers: ComClass<VertexBuffer>;
  isDeviceId(id: number): boolean;
  direct3dOf(owner: DirectDraw): number;
}

/** Stack arguments of the IDirect3D3 and IDirect3DVertexBuffer methods */
const DIRECT3D_ARGS = [3, 1, 1, 3, 3, 3, 3, 3, 5, 5, 4, 1];
const VERTEX_BUFFER_ARGS = [3, 1, 1, 4, 1, 8, 2, 3];
const SIZEOF_VERTEXBUFFERDESC = 16;
const DEPTH_FORMAT = { bpp: 16, r: 0, g: 0, b: 0, a: 0, depth: true };
const IID_IDIRECT3DDEVICE3 = 0xB0AB3B60;
const ENUMERATION_CANCEL = 0;
const FIND_BY_GUID = 0x8, FIND_GUID = 24, FIND_RESULT_GUID = 4, FIND_RESULT_DESCS = 20;
const DEVICES: [number[], string, string][] = [
  [RGB_DEVICE, 'Microsoft Direct3D RGB Software Emulation', 'RGB Emulation'],
  [HAL_DEVICE, 'Microsoft Direct3D Hardware acceleration through Direct3D HAL', 'Direct3D HAL'],
];

const vertexBufferMethods = (ctx: Context) => (get: () => VertexBuffer): ComMethods => {
  const { emu } = ctx, { memory } = emu;
  return {
    0: () => E_NOINTERFACE,
    1: () => ++get().references,
    2: () => (get().references = Math.max(0, get().references - 1)),
    3: () => { // Lock(this, flags, out, size)
      memory.writeU32(emu.readArg(2), get().address);
      if (emu.readArg(3)) memory.writeU32(emu.readArg(3), get().count * vertexLayout(get().fvf)!.stride);
      return D3D_OK;
    },
    4: () => D3D_OK, // Unlock
    5: () => DDERR_UNSUPPORTED, // ProcessVertices
    6: () => { // GetVertexBufferDesc(this, desc)
      const { caps, fvf, count } = get();
      [SIZEOF_VERTEXBUFFERDESC, caps, fvf, count].forEach((value, i) => memory.writeU32(emu.readArg(1) + i * 4, value));
      return D3D_OK;
    },
    7: () => D3D_OK, // Optimize
  };
};

/** The IDirect3D3 side of a DirectDraw object; gives its address, with a reference counted */
export function createDirect3D(ctx: Context, query: (owner: DirectDraw) => number): (owner: DirectDraw) => number {
  const { emu } = ctx, { memory } = emu;
  const addresses = new Map<DirectDraw, number>();
  const objects: D3DObjects = {
    viewports: new ComClass<ViewportObject>(emu, 'IDirect3DViewport3', VIEWPORT_ARGS, get => viewportMethods(ctx, objects)(get)),
    materials: new ComClass<Material>(emu, 'IDirect3DMaterial3', MATERIAL_ARGS, materialMethods(ctx)),
    vertexBuffers: new ComClass<VertexBuffer>(emu, 'IDirect3DVertexBuffer', VERTEX_BUFFER_ARGS, vertexBufferMethods(ctx)),
    isDeviceId: id => id === IID_IDIRECT3DDEVICE3,
    direct3dOf: owner => address(owner),
  };
  const devices = new ComClass<Device>(emu, 'IDirect3DDevice3', DEVICE_ARGS, deviceMethods(ctx, objects));
  const store = (index: number, value: number): number => {
    if (!emu.readArg(index)) return DDERR_INVALIDPARAMS;
    memory.writeU32(emu.readArg(index), value);
    return D3D_OK;
  };
  const writeGuid = (at: number, guid: number[]): void => guid.forEach((value, i) => memory.writeU32(at + i * 4, value));
  const writeText = (text: string): number => {
    const at = emu.allocHeap(text.length + 1);
    memory.writeCString(at, text);
    return at;
  };

  const direct3ds = new ComClass<DirectDraw>(emu, 'IDirect3D3', DIRECT3D_ARGS, get => ({
    0: () => query(get()),
    1: () => ++get().identity.references,
    2: () => (get().identity.references = Math.max(0, get().identity.references - 1)),
    3: () => { // EnumDevices(this, callback, context)
      const callback = emu.readArg(1), context = emu.readArg(2);
      if (!callback) return DDERR_INVALIDPARAMS;
      for (const [id, description, name] of DEVICES) {
        const guid = emu.allocHeap(id.length * 4);
        writeGuid(guid, id);
        const descs = [newDeviceDesc(emu), newDeviceDesc(emu)];
        // Only the hardware device has something to tell about hardware
        if (id === RGB_DEVICE) memory.writeU32(descs[0] + 4, 0);
        if (emu.callCallback(callback, [guid, writeText(description), writeText(name), ...descs, context]) === ENUMERATION_CANCEL) break;
      }
      return D3D_OK;
    },
    4: () => DDERR_UNSUPPORTED, // CreateLight
    5: () => store(1, objects.materials.create({ diffuse: 0xFFFFFFFF, references: 1 })), // CreateMaterial(this, out, outer)
    6: () => store(1, objects.viewports.create({ area: null, background: 0, references: 1, device: null })), // CreateViewport(this, out, outer)
    7: () => { // FindDevice(this, search, result)
      const search = emu.readArg(1), result = emu.readArg(2);
      const wanted = memory.readU32(search + 4) & FIND_BY_GUID ? memory.readU32(search + FIND_GUID) : HAL_DEVICE[0];
      const found = DEVICES.find(([id]) => id[0] === wanted);
      if (!found) return DDERR_NOTFOUND;
      writeGuid(result + FIND_RESULT_GUID, found[0]);
      const desc = newDeviceDesc(emu), size = memory.readU32(desc);
      for (const at of [0, size]) memory.copyBlock(result + FIND_RESULT_DESCS + at, desc, size);
      return D3D_OK;
    },
    8: () => { // CreateDevice(this, class, surface, out, outer)
      const id = memory.readU32(emu.readArg(1)), target = ctx.surfaces.get(emu.readArg(2))?.object;
      if (!target || !emu.readArg(3)) return DDERR_INVALIDPARAMS;
      store(3, 0);
      if (![HAL_DEVICE[0], RGB_DEVICE[0], MMX_DEVICE[0]].includes(id)) return DDERR_NOTFOUND;
      if (!(target.caps & DDSCAPS_3DDEVICE)) return DDERR_INVALIDCAPS;
      if (target.format.bpp !== 16 && target.format.bpp !== 32) return DDERR_INVALIDPIXELFORMAT;
      target.identity.references++;
      return store(3, devices.create(createDevice(get(), target)));
    },
    9: () => { // CreateVertexBuffer(this, desc, out, flags, outer)
      const [, caps, fvf, count] = [0, 1, 2, 3].map(i => memory.readU32(emu.readArg(1) + i * 4));
      const layout = vertexLayout(fvf);
      if (!layout || !count) return DDERR_INVALIDPARAMS;
      return store(2, objects.vertexBuffers.create({ fvf, count, caps, address: emu.allocHeap(count * layout.stride), references: 1 }));
    },
    10: () => { // EnumZBufferFormats(this, class, callback, context)
      const format = emu.allocHeap(SIZEOF_DDPIXELFORMAT);
      writePixelFormat(memory, format, DEPTH_FORMAT);
      memory.writeU32(format + 4, DDPF_ZBUFFER);
      emu.callCallback(emu.readArg(2), [format, emu.readArg(3)]);
      return D3D_OK;
    },
    11: () => D3D_OK, // EvictManagedTextures
  }));

  const address = (owner: DirectDraw): number => {
    let at = addresses.get(owner);
    if (at === undefined) addresses.set(owner, at = direct3ds.create(owner));
    return at;
  };
  return address;
}

