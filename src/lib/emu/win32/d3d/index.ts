import type { ComMethods } from '../com-object';
import { ComClass } from '../com-class';
import { DDERR_INVALIDCAPS, DDERR_INVALIDPARAMS, DDERR_INVALIDPIXELFORMAT, DDERR_NOTFOUND, DDSCAPS_3DDEVICE } from '../ddraw/constants';
import type { Context, DirectDraw } from '../ddraw/context';
import { SIZEOF_DDPIXELFORMAT, writePixelFormat } from '../ddraw/surface-desc';
import { newDeviceDesc } from './caps';
import { D3D_OK, HAL_DEVICE, MMX_DEVICE, RGB_DEVICE } from './constants';
import { DEPTH_FORMATS, DEVICE_ARGS, createDevice, deviceMethods, type Device, type ViewportObject } from './device';
import { Gpu } from './gpu';
import { newLight, newMaterial, type Light, type Material } from './lighting';
import type { D3DObjects, VertexBuffer } from './objects';
import { LIGHT_ARGS, MATERIAL_ARGS, VIEWPORT_ARGS, lightMethods, materialMethods, viewportMethods } from './viewport';
import { VERTEX_BUFFER_ARGS, vertexBufferMethods } from './vertex-buffer';
import { vertexLayout } from './vertices';

/** Stack arguments of the IDirect3D3 methods */
const DIRECT3D_ARGS = [3, 1, 1, 3, 3, 3, 3, 3, 5, 5, 4, 1];
const IID_IDIRECT3DDEVICE3 = 0xB0AB3B60;
const ENUMERATION_CANCEL = 0;
const FIND_BY_GUID = 0x8, FIND_GUID = 24, FIND_RESULT_GUID = 4, FIND_RESULT_DESCS = 20;
const DEVICES: [number[], string, string][] = [
  [RGB_DEVICE, 'Microsoft Direct3D RGB Software Emulation', 'RGB Emulation'],
  [HAL_DEVICE, 'Microsoft Direct3D Hardware acceleration through Direct3D HAL', 'Direct3D HAL'],
];

/** The IDirect3D3 side of a DirectDraw object; gives its address, with a reference counted */
export function createDirect3D(ctx: Context, query: (owner: DirectDraw) => number): (owner: DirectDraw) => number {
  const { emu } = ctx, { memory } = emu;
  const addresses = new Map<DirectDraw, number>();
  let gpu: Gpu | null | undefined;
  const objects: D3DObjects = {
    gpu: () => {
      if (gpu === undefined) ctx.pictures = gpu = Gpu.create(ctx);
      return gpu;
    },
    viewports: new ComClass<ViewportObject>(emu, 'IDirect3DViewport3', VIEWPORT_ARGS, get => viewportMethods(ctx, objects)(get)),
    materials: new ComClass<Material>(emu, 'IDirect3DMaterial3', MATERIAL_ARGS, materialMethods(ctx)),
    vertexBuffers: new ComClass<VertexBuffer>(emu, 'IDirect3DVertexBuffer', VERTEX_BUFFER_ARGS, get => vertexBufferMethods(ctx, objects, devices)(get)),
    lights: new ComClass<Light>(emu, 'IDirect3DLight', LIGHT_ARGS, lightMethods(ctx)),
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
        const descs = [newDeviceDesc(emu, objects.gpu() !== null), newDeviceDesc(emu, objects.gpu() !== null)];
        // Only the hardware device has something to tell about hardware
        if (id === RGB_DEVICE) memory.writeU32(descs[0] + 4, 0);
        if (emu.callCallback(callback, [guid, writeText(description), writeText(name), ...descs, context]) === ENUMERATION_CANCEL) break;
      }
      return D3D_OK;
    },
    4: () => store(1, objects.lights.create(newLight())), // CreateLight(this, out, outer)
    5: () => store(1, objects.materials.create(newMaterial())), // CreateMaterial(this, out, outer)
    6: () => store(1, objects.viewports.create({ area: null, background: 0, references: 1, device: null, lights: [] })), // CreateViewport(this, out, outer)
    7: () => { // FindDevice(this, search, result)
      const search = emu.readArg(1), result = emu.readArg(2);
      const wanted = memory.readU32(search + 4) & FIND_BY_GUID ? memory.readU32(search + FIND_GUID) : HAL_DEVICE[0];
      const found = DEVICES.find(([id]) => id[0] === wanted);
      if (!found) return DDERR_NOTFOUND;
      writeGuid(result + FIND_RESULT_GUID, found[0]);
      const desc = newDeviceDesc(emu, objects.gpu() !== null), size = memory.readU32(desc);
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
      for (const depth of objects.gpu() ? DEPTH_FORMATS : DEPTH_FORMATS.slice(0, 1)) {
        writePixelFormat(memory, format, depth);
        if (emu.callCallback(emu.readArg(2), [format, emu.readArg(3)]) === ENUMERATION_CANCEL) break;
      }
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

