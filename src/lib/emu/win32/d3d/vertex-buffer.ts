import type { ComClass } from '../com-class';
import type { ComMethods } from '../com-object';
import { DDERR_INVALIDPARAMS, E_NOINTERFACE } from '../ddraw/constants';
import type { Context } from '../ddraw/context';
import { D3DERR_NOVIEWPORTS, D3D_OK, DRAW_DO_NOT_LIGHT, VERTEX_OPERATION } from './constants';
import type { Device } from './device';
import type { D3DObjects, VertexBuffer } from './objects';
import { processVertices } from './process-vertices';
import { PART, project, readBlock, toBits, vertexLayout } from './vertices';

/** Stack arguments of the IDirect3DVertexBuffer methods */
export const VERTEX_BUFFER_ARGS = [3, 1, 1, 4, 1, 8, 2, 3];
const SIZEOF_VERTEXBUFFERDESC = 16;

export const vertexBufferMethods = (ctx: Context, objects: D3DObjects, devices: ComClass<Device>) => (get: () => VertexBuffer): ComMethods => {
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
    5: () => { // ProcessVertices(this, operation, first, count, source, sourceFirst, device, flags)
      const [, operation, first, count, sourceAddress, sourceFirst, deviceAddress] = [0, 1, 2, 3, 4, 5, 6].map(i => emu.readArg(i));
      const source = objects.vertexBuffers.get(sourceAddress), device = devices.get(deviceAddress), target = get();
      const to = vertexLayout(target.fvf), from = source && vertexLayout(source.fvf);
      if (!source || !from || !to?.transformed || !device || !(operation & VERTEX_OPERATION.transform)
        || first + count > target.count || sourceFirst + count > source.count) return DDERR_INVALIDPARAMS;
      const area = objects.viewports.get(device.current)?.area;
      if (!area) return D3DERR_NOVIEWPORTS;
      const block = readBlock(memory, source.address + sourceFirst * from.stride, from, count);
      const { floats, words, stride } = processVertices(objects, device, block, operation & VERTEX_OPERATION.light ? 0 : DRAW_DO_NOT_LIGHT);
      for (let i = 0; i < count; i++) {
        const at = i * stride, out = target.address + (first + i) * to.stride;
        const place = from.transformed ? { x: floats[at], y: floats[at + 1], z: floats[at + 2], rhw: floats[at + 3] }
          : project({ x: floats[at], y: floats[at + 1], z: floats[at + 2], w: floats[at + 3] }, area);
        [place.x, place.y, place.z, place.rhw].forEach((value, k) => memory.writeU32(out + k * 4, toBits(value)));
        if (to.diffuse) memory.writeU32(out + to.diffuse, words[at + PART.diffuse]);
        if (to.specular) memory.writeU32(out + to.specular, words[at + PART.specular]);
        to.textures.forEach(({ offset, size }, set) => {
          for (let k = 0; k < size && set < from.textures.length; k++) memory.writeU32(out + offset + k * 4, block.words[((i * from.stride + from.textures[set].offset) >> 2) + k]);
        });
      }
      return D3D_OK;
    },
    6: () => { // GetVertexBufferDesc(this, desc)
      const { caps, fvf, count } = get();
      [SIZEOF_VERTEXBUFFERDESC, caps, fvf, count].forEach((value, i) => memory.writeU32(emu.readArg(1) + i * 4, value));
      return D3D_OK;
    },
    7: () => D3D_OK, // Optimize
  };
};
