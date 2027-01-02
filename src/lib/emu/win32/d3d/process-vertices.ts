import { DRAW_DO_NOT_LIGHT, LIGHT_STATE, TRANSFORM } from './constants';
import type { Device } from './device';
import { Lighting, packColor, vertexFog } from './lighting';
import type { D3DObjects } from './objects';
import { IDENTITY, PART, multiply, newVertices, type Matrix, type VertexBlock, type Vertices } from './vertices';

const WHITE = 0xFFFFFFFF, NO_FOG = 0xFF000000;

/** From model coordinates to those of the visible volume */
export function transformOf({ matrices }: Device): Matrix {
  const [world, view, projection] = [TRANSFORM.world, TRANSFORM.view, TRANSFORM.projection].map(kind => matrices.get(kind) ?? IDENTITY);
  return multiply(multiply(world, view), projection);
}

/** Transform and light vertices as the state of the device says */
export function processVertices(objects: D3DObjects, device: Device, { layout, words, count }: VertexBlock, flags: number): Vertices {
  const result = newVertices(layout.transformed, count, layout.textures.length);
  const floats = new Float32Array(words.buffer, words.byteOffset, words.length), { floats: out, words: outWords } = result;
  const stride = layout.stride >> 2, m = transformOf(device);
  const [normal, diffuse, specular] = [layout.normal, layout.diffuse, layout.specular].map(offset => offset >> 2);

  const material = layout.transformed ? undefined : objects.materials.get(device.lightStates.get(LIGHT_STATE.material) ?? 0);
  const lighting = material && normal && !(flags & DRAW_DO_NOT_LIGHT)
    ? new Lighting(device, material, (objects.viewports.get(device.current)?.lights ?? []).flatMap(address => objects.lights.get(address) ?? [])) : null;
  const fog = layout.transformed ? null : vertexFog(device);
  const plain = material && normal ? packColor(material.diffuse) : WHITE;

  for (let i = 0; i < count; i++) {
    const from = i * stride, to = i * result.stride;
    const x = floats[from], y = floats[from + 1], z = floats[from + 2];
    if (layout.transformed) {
      for (let k = 0; k < 4; k++) out[to + k] = floats[from + k];
    } else {
      for (let k = 0; k < 4; k++) out[to + k] = x * m[k] + y * m[4 + k] + z * m[8 + k] + m[12 + k];
    }
    let color = diffuse ? words[from + diffuse] : plain, shine = specular ? words[from + specular] : NO_FOG;
    if (lighting) [color, shine] = lighting.colorsOf([x, y, z], [floats[from + normal], floats[from + normal + 1], floats[from + normal + 2]], diffuse ? color : undefined);
    if (fog) shine = (shine & 0xFFFFFF) | (fog(x, y, z) << 24);
    outWords[to + PART.diffuse] = color;
    outWords[to + PART.specular] = shine;
    layout.textures.forEach(({ offset, size }, set) => {
      out[to + PART.textures + set * 2] = floats[from + (offset >> 2)];
      if (size > 1) out[to + PART.textures + set * 2 + 1] = floats[from + (offset >> 2) + 1];
    });
  }
  return result;
}
