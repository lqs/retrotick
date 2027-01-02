/** Textures and display lists: wglShareLists lets several rendering contexts use the same ones */
import * as GL from './constants';
import type { Command } from './lists';

export interface TextureLevel {
  width: number; height: number; border: number; internalFormat: number;
  /** RGBA, or null for a picture of colour indices */
  colors: Uint8Array | null; indices: Uint16Array | null;
}
export interface Palette { internalFormat: number; colors: Uint8Array; /** The same for palettes with the same colours */ id: string }

const LAST_LEVEL = 1000;
const IDENTITY_BYTES = 0x8000;

export class Texture {
  levels = new Map<number, TextureLevel>();
  params = { minFilter: GL.NEAREST_MIPMAP_LINEAR, magFilter: GL.LINEAR, wrapS: GL.REPEAT, wrapT: GL.REPEAT, border: [0, 0, 0, 0], priority: 1 };
  palette: Palette | null = null;
  /** Goes up with every change of the pictures, and with those of the parameters */
  version = 0;
  paramVersion = 0;
  constructor(readonly target: number) {}

  /** Whether it can be used: with mipmaps, all levels have to be there */
  get complete(): boolean {
    const base = this.levels.get(0);
    if (!base || !base.width || !base.height) return false;
    if (this.params.minFilter === GL.NEAREST || this.params.minFilter === GL.LINEAR) return true;
    let width = base.width - 2 * base.border, height = this.target === GL.TEXTURE_1D ? 1 : base.height - 2 * base.border;
    for (let level = 1; width > 1 || height > 1; level++) {
      width = Math.max(1, width >> 1);
      height = Math.max(1, height >> 1);
      const at = this.levels.get(level);
      if (!at || at.width - 2 * at.border !== width || (this.target !== GL.TEXTURE_1D && at.height - 2 * at.border !== height) || at.internalFormat !== base.internalFormat || level > LAST_LEVEL) return false;
    }
    return true;
  }
}

export class GLObjects {
  textures = new Map<number, Texture>();
  lists = new Map<number, Command[]>();
  sharedPalette: Palette | null = null;

  /** The texture with a name; name 0 is one of its own for every target */
  texture(target: number, name: number): Texture {
    const key = name || -target;
    let texture = this.textures.get(key);
    if (!texture) this.textures.set(key, texture = new Texture(target));
    return texture;
  }
  /** The first of `count` names in a row that are not used */
  static freeNames(used: Map<number, unknown>, count: number): number {
    let first = 1;
    for (let i = 0; i < count; i++) if (used.has(first + i)) { first += i + 1; i = -1; }
    return first;
  }
}

/** Sizes of red, green, blue, alpha, luminance and intensity (and of colour indices) for each internal format */
const SIZES: [base: number, first: number, sizes: number[][]][] = [
  [GL.ALPHA, 0x803B, [[0, 0, 0, 4], [0, 0, 0, 8], [0, 0, 0, 12], [0, 0, 0, 16]]],
  [GL.LUMINANCE, 0x803F, [4, 8, 12, 16].map(size => [0, 0, 0, 0, size])],
  [GL.LUMINANCE_ALPHA, 0x8043, [[4, 4], [2, 6], [8, 8], [4, 12], [12, 12], [16, 16]].map(([l, a]) => [0, 0, 0, a, l])],
  [GL.INTENSITY, 0x804A, [4, 8, 12, 16].map(size => [0, 0, 0, 0, 0, size])],
  [GL.RGB, 0x804E, [[2, 2, 2], [4, 4, 4], [5, 5, 5], [8, 8, 8], [10, 10, 10], [12, 12, 12], [16, 16, 16]]],
  [GL.RGBA, 0x8055, [[2, 2, 2, 2], [4, 4, 4, 4], [5, 5, 5, 1], [8, 8, 8, 8], [10, 10, 10, 2], [12, 12, 12, 12], [16, 16, 16, 16]]],
  [GL.COLOR_INDEX, 0x80E2, [1, 2, 4, 8, 12, 16].map(size => [0, 0, 0, 0, 0, 0, size])],
  [GL.RGB, 0x2A10, [[3, 3, 2]]],
];
const FORMATS = new Map<number, { base: number; sizes: number[] }>([
  ...([[1, GL.LUMINANCE], [2, GL.LUMINANCE_ALPHA], [3, GL.RGB], [4, GL.RGBA]] as const).map(([count, base]) => [count, { base, sizes: plainSizes(base) }] as const),
  ...[GL.ALPHA, GL.LUMINANCE, GL.LUMINANCE_ALPHA, GL.INTENSITY, GL.RGB, GL.RGBA].map(base => [base, { base, sizes: plainSizes(base) }] as const),
  ...SIZES.flatMap(([base, first, sizes]) => sizes.map((size, i) => [first + i, { base, sizes: size }] as const)),
]);
function plainSizes(base: number): number[] {
  return base === GL.ALPHA ? [0, 0, 0, 8] : base === GL.LUMINANCE ? [0, 0, 0, 0, 8] : base === GL.LUMINANCE_ALPHA ? [0, 0, 0, 8, 8]
    : base === GL.INTENSITY ? [0, 0, 0, 0, 0, 8] : base === GL.RGB ? [8, 8, 8] : [8, 8, 8, 8];
}
/** What an internal format holds: GL_RGB, GL_LUMINANCE and so on; undefined for one that there is not */
export const baseFormat = (internalFormat: number): number | undefined => FORMATS.get(internalFormat)?.base;
export const componentSizes = (internalFormat: number): number[] => FORMATS.get(internalFormat)?.sizes ?? [];

/** Keep of colours only what a format holds, in the way in which textures are applied */
export function keepComponents(colors: Uint8Array | Uint8ClampedArray, base: number): Uint8Array {
  const out = new Uint8Array(colors.buffer, colors.byteOffset, colors.length);
  if (base === GL.RGBA) return out;
  for (let i = 0; i < out.length; i += 4) {
    if (base === GL.ALPHA) out[i] = out[i + 1] = out[i + 2] = 0;
    else if (base !== GL.RGB) out[i + 1] = out[i + 2] = out[i];
    if (base === GL.INTENSITY) out[i + 3] = out[i];
    else if (base === GL.RGB || base === GL.LUMINANCE) out[i + 3] = 255;
  }
  return out;
}

export function makePalette(internalFormat: number, colors: Uint8Array): Palette {
  let id = `${internalFormat}:`;
  for (let i = 0; i < colors.length; i += IDENTITY_BYTES) id += String.fromCharCode(...colors.subarray(i, i + IDENTITY_BYTES));
  return { internalFormat, colors, id };
}

/** The colours of a level as RGBA without its border */
export function levelColors(level: TextureLevel, palette: Palette | null): { width: number; height: number; colors: Uint8Array } {
  const { border, width, height, indices } = level, rows = Math.max(1, height - 2 * border), columns = width - 2 * border, top = height > 2 * border ? border : 0;
  let { colors } = level;
  if (indices) {
    colors = new Uint8Array(indices.length * 4);
    const table = palette?.colors, mask = table ? table.length / 4 - 1 : 0;
    if (table) for (let i = 0; i < indices.length; i++) for (let c = 0; c < 4; c++) colors[i * 4 + c] = table[(indices[i] & mask) * 4 + c];
  }
  if (!border) return { width, height, colors: colors! };
  const out = new Uint8Array(columns * rows * 4);
  for (let y = 0; y < rows; y++) out.set(colors!.subarray(((y + top) * width + border) * 4, ((y + top) * width + border + columns) * 4), y * columns * 4);
  return { width: columns, height: rows, colors: out };
}
