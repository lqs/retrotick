import type { ComMethods } from '../com-object';
import { DDERR_INVALIDPARAMS, DD_OK } from '../ddraw/constants';
import { beforeAccess, pixelsChanged, type Context, type Surface } from '../ddraw/context';
import { boundsOf, blit, toImageData } from '../ddraw/pixels';
import { paletteOf, querySurface } from '../ddraw/surface';
import type { Texels } from './rasterizer';

/** Stack arguments of the IDirect3DTexture2 methods */
export const TEXTURE_ARGS = [3, 1, 1, 3, 3, 2];

interface Cached { revision: number; colors: Uint32Array | null; sourceKey: number | undefined; texels: Texels }
const cache = new WeakMap<Surface, Cached>();

/** The pixels of a surface for drawing, kept until the surface changes */
export function texelsOf(ctx: Context, surface: Surface, useKey: boolean): Texels {
  const colors = surface.format.bpp === 8 ? paletteOf(ctx, surface) : null;
  const sourceKey = useKey ? surface.sourceKey : undefined;
  const known = cache.get(surface);
  if (known && known.revision === surface.revision && known.sourceKey === sourceKey
    && (!colors || known.colors?.every((color, i) => color === colors[i]))) return known.texels;
  const texels = decodeTexels(ctx, surface, sourceKey);
  cache.set(surface, { revision: surface.revision, colors: colors?.slice() ?? null, sourceKey, texels });
  return texels;
}

export function decodeTexels(ctx: Context, surface: Surface, sourceKey: number | undefined): Texels {
  beforeAccess(ctx, surface);
  const { memory } = ctx.emu, { width, height, format, pitch, pixels } = surface;
  const image = new Uint32Array(toImageData(memory, surface, boundsOf(surface), paletteOf(ctx, surface)).data.buffer);
  const hasAlpha = format.bpp !== 8 && format.a !== 0;
  const keyed = sourceKey === undefined ? null : new Uint8Array(width * height);
  if (!hasAlpha && !keyed) return { width, height, colors: image, keyed, hasAlpha };
  const size = format.bpp >> 3, alphaShift = 31 - Math.clz32(format.a & -format.a), alphaMax = format.a >>> alphaShift;
  for (let y = 0; y < height; y++) {
    const raw = memory.slice(pixels + y * pitch, width * size);
    for (let x = 0; x < width; x++) {
      let value = 0;
      for (let i = 0; i < size; i++) value |= raw[x * size + i] << (i * 8);
      const at = y * width + x;
      if (hasAlpha) image[at] = (image[at] & 0xFFFFFF) | (Math.round((((value & format.a) >>> alphaShift) * 255) / alphaMax) << 24);
      if (keyed && value >>> 0 === sourceKey) keyed[at] = 1;
    }
  }
  return { width, height, colors: image, keyed, hasAlpha };
}

export function textureMethods(context: () => Context, destroy: (surface: Surface) => void) {
  return (get: () => Surface): ComMethods => {
    const ctx = context(), { emu } = ctx;
    return {
      0: () => querySurface(ctx, get()),
      1: () => ++get().identity.references,
      2: () => {
        const { identity } = get();
        if (identity.references && --identity.references === 0) destroy(get());
        return identity.references;
      },
      3: () => { emu.memory.writeU32(emu.readArg(2), emu.readArg(0)); return DD_OK; }, // GetHandle(this, device, out)
      4: () => DD_OK, // PaletteChanged(this, start, count)
      5: () => { // Load(this, source)
        const source = ctx.textures.get(emu.readArg(1)), target = get();
        if (!source) return DDERR_INVALIDPARAMS;
        const palettes = { sourcePalette: paletteOf(ctx, source), destPalette: paletteOf(ctx, target) };
        for (const surface of [source, target]) beforeAccess(ctx, surface);
        blit(emu.memory, target, boundsOf(target), source, boundsOf(source), boundsOf(target), palettes);
        pixelsChanged(target);
        return DD_OK;
      },
    };
  };
}
