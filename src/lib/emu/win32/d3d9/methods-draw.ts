import type { ComMethods } from '../com-object';
import { D3DERR_INVALIDCALL, D3DERR_NOTFOUND, D3D_OK } from './constants';
import type { Device } from './device';
import { bitsToFloat, Kind, type Rectangle } from './device-state';
import { indexSize, vertexCount } from './renderer';

const SIZEOF_RECT = 16;

/** Methods of IDirect3DDevice9 that draw */
export function drawMethods(device: Device): ComMethods {
  const { emu, renderer, classes } = device, { memory } = emu;
  const args = (...indices: number[]): number[] => indices.map(i => emu.readArg(i));
  const give = (out: number, object: { address: number; texture: { references: number } } | null): number => {
    if (!out) return D3DERR_INVALIDCALL;
    if (object) object.texture.references++;
    memory.writeU32(out, object?.address ?? 0);
    return object ? D3D_OK : D3DERR_NOTFOUND;
  };
  const forgetStream = (): void => device.write(Kind.stream, 0, { buffer: null, offset: 0, stride: 0 });

  return {
    37: () => { // SetRenderTarget(this, index, surface)
      const [index, address] = args(1, 2), surface = classes.surface.get(address) ?? null;
      if (index >= renderer.targets.length || (!surface && (address || !index))) return D3DERR_INVALIDCALL;
      device.setTarget(index, surface);
      return D3D_OK;
    },
    38: () => give(emu.readArg(2), renderer.targets[emu.readArg(1)] ?? null),
    39: () => { device.setDepth(classes.surface.get(emu.readArg(1)) ?? null); return D3D_OK; },
    40: () => give(emu.readArg(1), renderer.depth),
    41: () => D3D_OK, 42: () => D3D_OK, // BeginScene, EndScene
    43: () => { // Clear(this, count, rectangles, flags, color, z, stencil)
      const [count, rects, flags, color, z, stencil] = args(1, 2, 3, 4, 5, 6);
      const areas: Rectangle[] = count && rects ? Array.from({ length: count }, (_, i) => {
        const [left, top, right, bottom] = [0, 4, 8, 12].map(offset => memory.readU32(rects + i * SIZEOF_RECT + offset) | 0);
        return { x: left, y: top, width: right - left, height: bottom - top };
      }) : [device.state.viewport];
      renderer.clear(device.state, areas, flags, color, bitsToFloat(z), stencil);
      return D3D_OK;
    },
    81: () => { // DrawPrimitive(this, type, first vertex, count)
      const [type, first, count] = args(1, 2, 3);
      renderer.draw(device.state, type, first, vertexCount(type, count));
      return D3D_OK;
    },
    82: () => { // DrawIndexedPrimitive(this, type, base vertex, lowest index, vertices, first index, count)
      const [type, base, , , first, count] = args(1, 2, 3, 4, 5, 6), { indices } = device.state;
      if (!indices) return D3DERR_INVALIDCALL;
      const size = indexSize(indices.format);
      renderer.draw(device.state, type, base | 0, vertexCount(type, count), { size, offset: first * size });
      return D3D_OK;
    },
    83: () => { // DrawPrimitiveUP(this, type, count, vertices, stride)
      const [type, count, vertices, stride] = args(1, 2, 3, 4), n = vertexCount(type, count);
      if (!vertices || !stride) return D3DERR_INVALIDCALL;
      renderer.draw(device.state, type, 0, n, undefined, { data: memory.slice(vertices, n * stride), stride });
      forgetStream();
      return D3D_OK;
    },
    84: () => { // DrawIndexedPrimitiveUP(this, type, lowest index, vertices, count, indices, format, vertex data, stride)
      const [type, lowest, vertices, count, indices, format, data, stride] = args(1, 2, 3, 4, 5, 6, 7, 8), n = vertexCount(type, count), size = indexSize(format);
      if (!indices || !data || !stride) return D3DERR_INVALIDCALL;
      renderer.draw(device.state, type, 0, n, { size, offset: 0, data: memory.slice(indices, n * size) }, { data: memory.slice(data, (lowest + vertices) * stride), stride });
      forgetStream();
      device.write(Kind.indices, 0, null);
      return D3D_OK;
    },
  };
}
