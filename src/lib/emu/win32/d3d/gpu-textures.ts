import type { Context, Surface } from '../ddraw/context';
import { nextLevel } from '../ddraw/surface';
import { ADDRESS_MODE, FILTER_LINEAR, MIN_ANISOTROPIC, MIP_LINEAR, MIP_NONE, STAGE_STATE as TS } from './constants';
import type { Texels } from './rasterizer';
import { decodeTexels } from './texture';

interface Stored { texture: WebGLTexture; stamp: number; key: number | undefined; palette: number; levels: number }

/** Textures with the contents of surfaces, and samplers */
export class GpuTextures {
  private readonly stored = new WeakMap<Surface, Stored>();
  private readonly samplers = new Map<string, WebGLSampler>();
  private readonly anisotropic: EXT_texture_filter_anisotropic | null;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly ctx: Context) {
    this.anisotropic = gl.getExtension('EXT_texture_filter_anisotropic');
  }

  /** Whether `surface` has changed since its texture was made */
  isStale(surface: Surface, key: number | undefined): boolean {
    const known = this.stored.get(surface);
    return !known || known.stamp !== stampOf(surface) || known.key !== key || known.palette !== this.paletteOf(surface);
  }

  /** The texture with all levels of a surface; texels of the color `key` get no alpha */
  of(surface: Surface, key: number | undefined): Stored {
    const known = this.stored.get(surface);
    if (known && !this.isStale(surface, key)) return known;
    const { gl } = this, texture = known?.texture ?? gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    let levels = 0;
    for (let level: Surface | undefined = surface; level; level = nextLevel(level)) {
      const texels = decodeTexels(this.ctx, level, key);
      if (texels.keyed) hideKey(texels);
      const { width, height, colors } = texels;
      gl.texImage2D(gl.TEXTURE_2D, levels++, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(colors.buffer, colors.byteOffset, colors.byteLength));
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, levels - 1);
    const stored: Stored = { texture, stamp: stampOf(surface), key, palette: this.paletteOf(surface), levels };
    this.stored.set(surface, stored);
    return stored;
  }

  private paletteOf(surface: Surface): number { return surface.format.bpp === 8 ? this.ctx.paletteRevision + surface.palette : 0; }

  forget(surface: Surface): void {
    const known = this.stored.get(surface);
    if (known) this.gl.deleteTexture(known.texture);
    this.stored.delete(surface);
  }

  /** The sampler for the states of a texture stage */
  sampler(stage: Map<number, number>, levels: number): WebGLSampler {
    const { gl } = this, get = (state: number): number => stage.get(state) ?? 0;
    const anisotropy = get(TS.minFilter) === MIN_ANISOTROPIC ? Math.max(1, get(TS.maxAnisotropy)) : 1;
    const mip = levels > 1 ? get(TS.mipFilter) : MIP_NONE, first = get(TS.maxMipLevel);
    const values = [get(TS.minFilter) >= FILTER_LINEAR, get(TS.magFilter) >= FILTER_LINEAR, mip, get(TS.addressU), get(TS.addressV), anisotropy, first];
    const id = values.join();
    let sampler = this.samplers.get(id);
    if (sampler) return sampler;
    this.samplers.set(id, sampler = gl.createSampler());
    const [linear, magLinear] = values;
    const min = mip <= MIP_NONE ? (linear ? gl.LINEAR : gl.NEAREST)
      : mip === MIP_LINEAR ? (linear ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_LINEAR) : linear ? gl.LINEAR_MIPMAP_NEAREST : gl.NEAREST_MIPMAP_NEAREST;
    gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, min);
    gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, magLinear ? gl.LINEAR : gl.NEAREST);
    for (const [name, mode] of [[gl.TEXTURE_WRAP_S, get(TS.addressU)], [gl.TEXTURE_WRAP_T, get(TS.addressV)]] as const) {
      gl.samplerParameteri(sampler, name, mode === ADDRESS_MODE.mirror ? gl.MIRRORED_REPEAT : mode >= ADDRESS_MODE.clamp ? gl.CLAMP_TO_EDGE : gl.REPEAT);
    }
    gl.samplerParameterf(sampler, gl.TEXTURE_MIN_LOD, mip > MIP_NONE ? first : -1000);
    if (this.anisotropic && anisotropy > 1) gl.samplerParameterf(sampler, this.anisotropic.TEXTURE_MAX_ANISOTROPY_EXT, anisotropy);
    return sampler;
  }
}

/** Grows with every change of a surface or of one of its levels */
function stampOf(surface: Surface): number {
  let stamp = 0;
  for (let level: Surface | undefined = surface; level; level = nextLevel(level)) stamp += level.revision;
  return stamp;
}

/** Make the texels of the color key transparent, with the color of a neighbor so that filtering does not show the key */
function hideKey({ width, height, colors, keyed }: Texels): void {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      if (!keyed![at]) { if (!(colors[at] >>> 24)) colors[at] |= 1 << 24; continue; }
      const neighbors = [x > 0 ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y > 0 ? at - width : -1, y + 1 < height ? at + width : -1];
      const visible = neighbors.find(i => i >= 0 && !keyed![i]);
      colors[at] = visible === undefined ? 0 : colors[visible] & 0xFFFFFF;
    }
  }
}
