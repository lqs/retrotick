/** glTexImage and all that belongs to textures */
import * as GL from './constants';
import type { Pipeline } from './pipeline';
import { readColors, readValues } from './pixels';
import { baseFormat, componentSizes, keepComponents, makePalette, Texture, type TextureLevel } from './objects';
import type { GLState, PixelStore, TextureUnit } from './state';

/** The largest picture that programs are told of: some have tables for the sizes that there were */
export const MAX_TEXTURE_SIZE = 2048;
const MAX_LEVEL = Math.log2(MAX_TEXTURE_SIZE), PALETTE_INDEX_MASK = 0xFFFF;
const TEXTURE_ENV = 0x2300, TEXTURE_INDEX_SIZE = 0x80ED;
type Result = number; // an error, or GL_NO_ERROR

export interface Picture { width: number; height: number; format: number; type: number; /** Null for a picture without content */ data: Uint8Array | null; store: PixelStore }

/** Without gaps */
export const packedStore: PixelStore = { swapBytes: false, lsbFirst: false, rowLength: 0, skipRows: 0, skipPixels: 0, alignment: 1 };
export const plainTransfer = { mapColor: false, mapStencil: false, indexShift: 0, indexOffset: 0, scale: [1, 1, 1, 1], bias: [0, 0, 0, 0], depthScale: 1, depthBias: 0, zoomX: 1, zoomY: 1, readBuffer: GL.BACK };

export class Textures {
  private proxies = { [GL.PROXY_TEXTURE_1D]: new Texture(GL.TEXTURE_1D), [GL.PROXY_TEXTURE_2D]: new Texture(GL.TEXTURE_2D) } as Record<number, Texture>;
  constructor(private state: GLState, private pipeline: Pipeline) {}

  get unit(): TextureUnit { const { active, units } = this.state.attributes.texture; return units[active]; }
  /** The texture that a target stands for now; undefined when there is no such target */
  at(target: number): Texture | undefined {
    if (this.proxies[target]) return this.proxies[target];
    return target === GL.TEXTURE_1D || target === GL.TEXTURE_2D ? this.state.objects.texture(target, this.unit.bound[target]) : undefined;
  }

  bind(target: number, name: number): Result {
    if (!(target in this.unit.bound)) return GL.INVALID_ENUM;
    const { objects } = this.state, known = objects.textures.get(name);
    if (name && known && known.target !== target) return GL.INVALID_OPERATION;
    if (this.unit.bound[target] === name && known) return GL.NO_ERROR;
    this.pipeline.changing('texture');
    this.unit.bound[target] = name;
    objects.texture(target, name);
    return GL.NO_ERROR;
  }
  delete(names: number[]): void {
    const { objects, attributes: { texture: { units } } } = this.state;
    this.pipeline.changing('texture');
    for (const name of names) {
      const texture = name ? objects.textures.get(name) : undefined;
      if (!texture) continue;
      objects.textures.delete(name);
      this.pipeline.surface.forget(texture);
      for (const { bound } of units) if (bound[texture.target] === name) bound[texture.target] = 0;
    }
  }

  private level(internalFormat: number, border: number, picture: Picture, transfer: boolean): TextureLevel | null {
    const base = baseFormat(internalFormat), { width, height, format, type, data, store } = picture, { attributes: { pixelMode }, pixelMaps } = this.state;
    const made: TextureLevel = { width, height, border, internalFormat, colors: null, indices: null };
    if (base === GL.COLOR_INDEX) {
      made.indices = new Uint16Array(width * height);
      const values = data && format === GL.COLOR_INDEX ? readValues(data, store, width, height, format, type) : null;
      values?.forEach((value, i) => { made.indices![i] = value & PALETTE_INDEX_MASK; });
      return !data || values ? made : null;
    }
    const colors = data ? readColors(data, store, width, height, format, type, transfer ? pixelMode : plainTransfer, pixelMaps) : new Uint8Array(width * height * 4);
    if (!colors) return null;
    made.colors = keepComponents(colors, base!);
    return made;
  }

  image(target: number, level: number, internalFormat: number, border: number, picture: Picture): Result {
    const texture = this.at(target), proxy = target in this.proxies, { width, height } = picture;
    if (!texture) return GL.INVALID_ENUM;
    const fits = baseFormat(internalFormat) && level >= 0 && level <= MAX_LEVEL && (border === 0 || border === 1)
      && [width, height].every(size => size >= 0 && size <= MAX_TEXTURE_SIZE + 2 * border);
    if (proxy) {
      texture.levels.clear();
      if (fits) texture.levels.set(level, { width, height, border, internalFormat, colors: null, indices: null });
      return GL.NO_ERROR;
    }
    if (!fits) return GL.INVALID_VALUE;
    const made = this.level(internalFormat, border, picture, true);
    if (!made) return GL.INVALID_ENUM;
    this.pipeline.changing('texture');
    texture.levels.set(level, made);
    texture.version++;
    return GL.NO_ERROR;
  }

  subImage(target: number, level: number, x: number, y: number, picture: Picture): Result {
    const texture = target in this.proxies ? undefined : this.at(target), old = texture?.levels.get(level), { width, height } = picture;
    if (!texture) return GL.INVALID_ENUM;
    if (!old) return GL.INVALID_OPERATION;
    const { border } = old, left = x + border, bottom = target === GL.TEXTURE_1D ? 0 : y + border;
    if (width < 0 || height < 0 || left < 0 || bottom < 0 || left + width > old.width || bottom + height > old.height) return GL.INVALID_VALUE;
    const made = this.level(old.internalFormat, 0, picture, true);
    if (!made) return GL.INVALID_ENUM;
    if (!picture.data) return GL.NO_ERROR;
    this.pipeline.changing('texture');
    for (let row = 0; row < height; row++) {
      const to = (bottom + row) * old.width + left, from = row * width;
      if (old.indices) old.indices.set(made.indices!.subarray(from, from + width), to);
      else old.colors!.set(made.colors!.subarray(from * 4, (from + width) * 4), to * 4);
    }
    texture.version++;
    return GL.NO_ERROR;
  }

  /** Part of the window as a picture; outside of it there is nothing */
  private fromWindow(x: number, y: number, width: number, height: number): Picture {
    this.pipeline.flush();
    return { width, height, format: GL.RGBA, type: GL.UNSIGNED_BYTE, data: this.pipeline.surface.readColors(x, y, width, height), store: packedStore };
  }
  copyImage(target: number, level: number, internalFormat: number, x: number, y: number, width: number, height: number, border: number): Result {
    if (target in this.proxies || baseFormat(internalFormat) === GL.COLOR_INDEX) return GL.INVALID_ENUM;
    if (width < 0 || height < 0 || width > MAX_TEXTURE_SIZE + 2 || height > MAX_TEXTURE_SIZE + 2) return GL.INVALID_VALUE;
    return this.image(target, level, internalFormat, border, this.fromWindow(x, y, width, height));
  }
  copySubImage(target: number, level: number, toX: number, toY: number, x: number, y: number, width: number, height: number): Result {
    if (width < 0 || height < 0 || width > MAX_TEXTURE_SIZE + 2 || height > MAX_TEXTURE_SIZE + 2) return GL.INVALID_VALUE;
    return this.subImage(target, level, toX, toY, this.fromWindow(x, y, width, height));
  }

  /** glColorTableEXT, and glColorSubTableEXT with a place to `start` */
  colorTable(target: number, internalFormat: number, start: number, picture: Picture): Result {
    const { state: { objects } } = this, shared = target === GL.SHARED_TEXTURE_PALETTE, texture = shared ? null : this.at(target);
    if (!shared && !texture) return GL.INVALID_ENUM;
    const old = shared ? objects.sharedPalette : texture!.palette, format = start < 0 ? internalFormat : old?.internalFormat ?? GL.RGBA, base = baseFormat(format);
    if (!base || base === GL.COLOR_INDEX) return GL.INVALID_ENUM;
    if (picture.width < 0 || (start < 0 && Math.log2(picture.width) % 1)) return GL.INVALID_VALUE;
    const read = picture.data && readColors(picture.data, picture.store, picture.width, 1, picture.format, picture.type, plainTransfer, new Map());
    if (!read) return GL.INVALID_ENUM;
    const entries = keepComponents(read, base);
    let colors = entries;
    if (start >= 0) {
      colors = Uint8Array.from(old?.colors ?? []);
      if ((start + picture.width) * 4 > colors.length) return GL.INVALID_VALUE;
      colors.set(entries, start * 4);
    }
    const palette = makePalette(format, colors);
    if (palette.id === old?.id) return GL.NO_ERROR;
    this.pipeline.changing('texture');
    if (shared) objects.sharedPalette = palette; else texture!.palette = palette;
    return GL.NO_ERROR;
  }
  paletteOf(target: number): { internalFormat: number; colors: Uint8Array } | null {
    return (target === GL.SHARED_TEXTURE_PALETTE ? this.state.objects.sharedPalette : this.at(target)?.palette) ?? null;
  }

  parameter(target: number, name: number, values: number[]): Result {
    const texture = target in this.proxies ? undefined : this.at(target), [value] = values;
    if (!texture) return GL.INVALID_ENUM;
    const { params } = texture, set = (key: 'minFilter' | 'magFilter' | 'wrapS' | 'wrapT' | 'priority', valid: boolean): Result => {
      if (!valid) return GL.INVALID_ENUM;
      if (params[key] === value) return GL.NO_ERROR;
      this.pipeline.changing('texture');
      params[key] = value;
      texture.paramVersion++;
      return GL.NO_ERROR;
    };
    const isWrap = value === GL.CLAMP || value === GL.REPEAT || value === GL.CLAMP_TO_EDGE;
    switch (name) {
      case GL.TEXTURE_MIN_FILTER: return set('minFilter', value === GL.NEAREST || value === GL.LINEAR || (value >= 0x2700 && value <= 0x2703));
      case GL.TEXTURE_MAG_FILTER: return set('magFilter', value === GL.NEAREST || value === GL.LINEAR);
      case GL.TEXTURE_WRAP_S: return set('wrapS', isWrap);
      case GL.TEXTURE_WRAP_T: return set('wrapT', isWrap);
      case GL.TEXTURE_PRIORITY: return set('priority', true);
      case GL.TEXTURE_BORDER_COLOR: params.border = values.slice(0, 4); return GL.NO_ERROR;
      default: return GL.INVALID_ENUM;
    }
  }
  /** Values of glGetTexParameter */
  getParameter(target: number, name: number): number[] | null {
    const params = this.at(target)?.params;
    if (!params) return null;
    const known: Record<number, number[]> = {
      [GL.TEXTURE_MIN_FILTER]: [params.minFilter], [GL.TEXTURE_MAG_FILTER]: [params.magFilter], [GL.TEXTURE_WRAP_S]: [params.wrapS], [GL.TEXTURE_WRAP_T]: [params.wrapT],
      [GL.TEXTURE_PRIORITY]: [params.priority], [GL.TEXTURE_RESIDENT]: [1], [GL.TEXTURE_BORDER_COLOR]: params.border,
    };
    return known[name] ?? null;
  }
  getLevelParameter(target: number, level: number, name: number): number[] | null {
    const texture = this.at(target), at = texture?.levels.get(level);
    if (!texture) return null;
    const sizes = at ? componentSizes(at.internalFormat) : [];
    if (name >= GL.TEXTURE_RED_SIZE && name <= GL.TEXTURE_INTENSITY_SIZE) return [[sizes[0], sizes[1], sizes[2], sizes[3], sizes[4], sizes[5]][name - GL.TEXTURE_RED_SIZE] ?? 0];
    switch (name) {
      case GL.TEXTURE_WIDTH: return [at?.width ?? 0];
      case GL.TEXTURE_HEIGHT: return [at?.height ?? 0];
      case GL.TEXTURE_INTERNAL_FORMAT: return [at?.internalFormat ?? 1];
      case GL.TEXTURE_BORDER: return [at?.border ?? 0];
      case TEXTURE_INDEX_SIZE: return [sizes[6] ?? 0];
      default: return null;
    }
  }

  environment(target: number, name: number, values: number[]): Result {
    if (target !== TEXTURE_ENV) return GL.INVALID_ENUM;
    const { unit } = this, [value] = values;
    const change = (apply: () => void): Result => { this.pipeline.changing('texture'); apply(); return GL.NO_ERROR; };
    if (name >= GL.SOURCE0_RGB && name < GL.SOURCE0_RGB + 3) return change(() => { unit.sourceRgb[name - GL.SOURCE0_RGB] = value; });
    if (name >= GL.SOURCE0_ALPHA && name < GL.SOURCE0_ALPHA + 3) return change(() => { unit.sourceAlpha[name - GL.SOURCE0_ALPHA] = value; });
    if (name >= GL.OPERAND0_RGB && name < GL.OPERAND0_RGB + 3) return change(() => { unit.operandRgb[name - GL.OPERAND0_RGB] = value; });
    if (name >= GL.OPERAND0_ALPHA && name < GL.OPERAND0_ALPHA + 3) return change(() => { unit.operandAlpha[name - GL.OPERAND0_ALPHA] = value; });
    switch (name) {
      case GL.TEXTURE_ENV_MODE:
        if (![GL.MODULATE, GL.DECAL, GL.TEXTURE_ENV_BLEND, GL.REPLACE, GL.ADD, GL.COMBINE].includes(value)) return GL.INVALID_ENUM;
        return unit.envMode === value ? GL.NO_ERROR : change(() => { unit.envMode = value; });
      case GL.TEXTURE_ENV_COLOR: return change(() => { unit.envColor = values.slice(0, 4).map(v => Math.min(1, Math.max(0, v))); });
      case GL.COMBINE_RGB: return change(() => { unit.combineRgb = value; });
      case GL.COMBINE_ALPHA: return change(() => { unit.combineAlpha = value; });
      case GL.RGB_SCALE: return change(() => { unit.rgbScale = value; });
      case GL.ALPHA_SCALE: return change(() => { unit.alphaScale = value; });
      default: return GL.INVALID_ENUM;
    }
  }
  getEnvironment(name: number): number[] | null {
    const { unit } = this;
    const lists: [number, number[]][] = [[GL.SOURCE0_RGB, unit.sourceRgb], [GL.SOURCE0_ALPHA, unit.sourceAlpha], [GL.OPERAND0_RGB, unit.operandRgb], [GL.OPERAND0_ALPHA, unit.operandAlpha]];
    for (const [first, list] of lists) if (name >= first && name < first + list.length) return [list[name - first]];
    const known: Record<number, number[]> = {
      [GL.TEXTURE_ENV_MODE]: [unit.envMode], [GL.TEXTURE_ENV_COLOR]: unit.envColor, [GL.COMBINE_RGB]: [unit.combineRgb], [GL.COMBINE_ALPHA]: [unit.combineAlpha],
      [GL.RGB_SCALE]: [unit.rgbScale], [GL.ALPHA_SCALE]: [unit.alphaScale],
    };
    return known[name] ?? null;
  }
}
