/** Pictures in the memory of the program: reading, writing and what glPixelTransfer does to them in between */
import * as GL from './constants';
import type { Attributes, PixelStore } from './state';

/** The components of each format, as places in RGBA; luminance goes to red, green and blue */
const COMPONENTS: Record<number, number[]> = {
  [GL.RED]: [0], [GL.GREEN]: [1], [GL.BLUE]: [2], [GL.ALPHA]: [3], [GL.RGB]: [0, 1, 2], [GL.RGBA]: [0, 1, 2, 3], [GL.BGR]: [2, 1, 0], [GL.BGRA]: [2, 1, 0, 3],
  [GL.LUMINANCE]: [0], [GL.LUMINANCE_ALPHA]: [0, 3], [GL.COLOR_INDEX]: [0], [GL.STENCIL_INDEX]: [0], [GL.DEPTH_COMPONENT]: [0],
};
const isGrey = (format: number): boolean => format === GL.LUMINANCE || format === GL.LUMINANCE_ALPHA;
const isIndex = (format: number): boolean => format === GL.COLOR_INDEX || format === GL.STENCIL_INDEX;

/** Bytes of a type, and the width of each component of the packed ones, from the highest bits down */
const TYPE_SIZES: Record<number, number> = {
  [GL.BYTE]: 1, [GL.UNSIGNED_BYTE]: 1, [GL.SHORT]: 2, [GL.UNSIGNED_SHORT]: 2, [GL.INT]: 4, [GL.UNSIGNED_INT]: 4, [GL.FLOAT]: 4,
};
const PACKED: Record<number, { bytes: number; widths: number[] }> = {
  0x8032: { bytes: 1, widths: [3, 3, 2] }, 0x8033: { bytes: 2, widths: [4, 4, 4, 4] }, 0x8034: { bytes: 2, widths: [5, 5, 5, 1] },
  0x8035: { bytes: 4, widths: [8, 8, 8, 8] }, 0x8036: { bytes: 4, widths: [10, 10, 10, 2] },
};

interface Layout { rowBytes: number; pixelBytes: number; start: number; size: number }

/** Where the pixels are; null for a format or type that there is not */
export function layoutOf(store: PixelStore, width: number, height: number, format: number, type: number): Layout | null {
  const count = COMPONENTS[format]?.length;
  if (!count) return null;
  const perRow = store.rowLength || width, align = (bytes: number) => Math.ceil(bytes / store.alignment) * store.alignment;
  if (type === GL.BITMAP) {
    const rowBytes = align(Math.ceil(perRow / 8));
    return { rowBytes, pixelBytes: 0, start: store.skipRows * rowBytes, size: (store.skipRows + height) * rowBytes };
  }
  const pixelBytes = PACKED[type]?.bytes ?? (TYPE_SIZES[type] ?? 0) * count;
  if (!pixelBytes) return null;
  const rowBytes = align(perRow * pixelBytes), start = store.skipRows * rowBytes + store.skipPixels * pixelBytes;
  return { rowBytes, pixelBytes, start, size: height && width ? start + (height - 1) * rowBytes + width * pixelBytes : 0 };
}

const maxOf = (type: number): number => (type === GL.UNSIGNED_BYTE ? 255 : type === GL.UNSIGNED_SHORT ? 65535 : 4294967295);

function readComponent(view: DataView, at: number, type: number, little: boolean, index: boolean): number {
  switch (type) {
    case GL.UNSIGNED_BYTE: return index ? view.getUint8(at) : view.getUint8(at) / 255;
    case GL.BYTE: return index ? view.getInt8(at) : (2 * view.getInt8(at) + 1) / 255;
    case GL.UNSIGNED_SHORT: return index ? view.getUint16(at, little) : view.getUint16(at, little) / 65535;
    case GL.SHORT: return index ? view.getInt16(at, little) : (2 * view.getInt16(at, little) + 1) / 65535;
    case GL.UNSIGNED_INT: return index ? view.getUint32(at, little) : view.getUint32(at, little) / 4294967295;
    case GL.INT: return index ? view.getInt32(at, little) : (2 * view.getInt32(at, little) + 1) / 4294967295;
    default: return view.getFloat32(at, little);
  }
}

/** One value for each pixel: colour indices, stencil values or depths */
export function readValues(data: Uint8Array, store: PixelStore, width: number, height: number, format: number, type: number): Float32Array | null {
  const layout = layoutOf(store, width, height, format, type), out = new Float32Array(width * height);
  if (!layout) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let y = 0; y < height; y++) {
    const row = layout.start + y * layout.rowBytes;
    for (let x = 0; x < width; x++) {
      const bit = store.skipPixels + x;
      out[y * width + x] = type === GL.BITMAP
        ? data[row + (bit >> 3)] >> (store.lsbFirst ? bit & 7 : 7 - (bit & 7)) & 1
        : readComponent(view, row + x * layout.pixelBytes, type, !store.swapBytes, isIndex(format));
    }
  }
  return out;
}

type Transfer = Attributes['pixelMode'];
type Maps = Map<number, number[]>;

/** A table of glPixelMap; those for components take values from 0 to 1 */
const lookUp = (maps: Maps, map: number, value: number, byIndex: boolean): number => {
  const table = maps.get(map) ?? [0];
  return table[byIndex ? Math.max(0, Math.floor(value)) % table.length : Math.round(Math.min(1, Math.max(0, value)) * (table.length - 1))];
};

const changesColor = ({ mapColor, scale, bias }: Transfer): boolean => mapColor || scale.some(v => v !== 1) || bias.some(v => v !== 0);

function transferColor(rgba: Float32Array, transfer: Transfer, maps: Maps): void {
  for (let i = 0; i < rgba.length; i++) {
    const value = rgba[i] * transfer.scale[i & 3] + transfer.bias[i & 3];
    rgba[i] = transfer.mapColor ? lookUp(maps, GL.PIXEL_MAP_R_TO_R + (i & 3), value, false) : value;
  }
}

/** Colours as RGBA bytes, the first line first as it is in memory */
export function readColors(
  data: Uint8Array, store: PixelStore, width: number, height: number, format: number, type: number, transfer: Transfer, maps: Maps,
): Uint8ClampedArray<ArrayBuffer> | null {
  const layout = layoutOf(store, width, height, format, type), places = COMPONENTS[format];
  if (!layout || format === GL.STENCIL_INDEX || format === GL.DEPTH_COMPONENT) return null;
  const out = new Uint8ClampedArray(width * height * 4), count = places.length, grey = isGrey(format), plain = !changesColor(transfer);
  if (format === GL.COLOR_INDEX) {
    const indices = readValues(data, store, width, height, format, type)!;
    indices.forEach((index, i) => {
      const shifted = index * 2 ** transfer.indexShift + transfer.indexOffset;
      for (let c = 0; c < 4; c++) out[i * 4 + c] = lookUp(maps, GL.PIXEL_MAP_I_TO_R + c, shifted, true) * 255;
    });
    return out;
  }
  if (type === GL.UNSIGNED_BYTE && plain) {
    for (let y = 0, to = 0; y < height; y++) {
      for (let x = 0, at = layout.start + y * layout.rowBytes; x < width; x++, to += 4) {
        out[to + 3] = 255;
        for (let c = 0; c < count; c++) out[to + places[c]] = data[at++];
        if (grey) out[to + 1] = out[to + 2] = out[to];
      }
    }
    return out;
  }
  const colors = new Float32Array(width * height * 4), view = new DataView(data.buffer, data.byteOffset, data.byteLength), packed = PACKED[type];
  for (let y = 0, to = 0; y < height; y++) {
    for (let x = 0; x < width; x++, to += 4) {
      const at = layout.start + y * layout.rowBytes + x * layout.pixelBytes;
      colors[to + 3] = 1;
      if (packed) {
        const word = packed.bytes === 1 ? view.getUint8(at) : packed.bytes === 2 ? view.getUint16(at, !store.swapBytes) : view.getUint32(at, !store.swapBytes);
        let shift = packed.bytes * 8;
        packed.widths.forEach((bits, c) => {
          shift -= bits;
          if (c < count) colors[to + places[c]] = (word >>> shift & (1 << bits) - 1) / ((1 << bits) - 1);
        });
      } else for (let c = 0; c < count; c++) colors[to + places[c]] = readComponent(view, at + c * layout.pixelBytes / count, type, !store.swapBytes, false);
      if (grey) colors[to + 1] = colors[to + 2] = colors[to];
    }
  }
  if (!plain) transferColor(colors, transfer, maps);
  for (let i = 0; i < colors.length; i++) out[i] = colors[i] * 255;
  return out;
}

/** Put a picture into the memory of the program, in `out`, which holds what is there now. `values` has RGBA or single values */
export function writePixels(
  out: Uint8Array, store: PixelStore, width: number, height: number, format: number, type: number, values: Float32Array,
): void {
  const layout = layoutOf(store, width, height, format, type);
  if (!layout) return;
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength), places = COMPONENTS[format], count = places.length, little = !store.swapBytes, packed = PACKED[type];
  const single = isIndex(format) || format === GL.DEPTH_COMPONENT, grey = isGrey(format), index = isIndex(format);
  const clamp = (v: number): number => Math.min(1, Math.max(0, v));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * (single ? 1 : 4);
      const component = (c: number): number => (grey && !c ? values[from] + values[from + 1] + values[from + 2] : values[from + (single ? 0 : places[c])]);
      if (type === GL.BITMAP) {
        const bit = store.skipPixels + x, at = layout.start + y * layout.rowBytes + (bit >> 3), mask = store.lsbFirst ? 1 << (bit & 7) : 0x80 >> (bit & 7);
        out[at] = component(0) & 1 ? out[at] | mask : out[at] & ~mask;
        continue;
      }
      const at = layout.start + y * layout.rowBytes + x * layout.pixelBytes;
      if (packed) {
        let word = 0;
        packed.widths.forEach((bits, c) => { word = word * 2 ** bits + Math.round(clamp(component(c)) * ((1 << bits) - 1)); });
        if (packed.bytes === 1) view.setUint8(at, word); else if (packed.bytes === 2) view.setUint16(at, word, little); else view.setUint32(at, word, little);
        continue;
      }
      for (let c = 0; c < count; c++) {
        const value = component(c), to = at + c * layout.pixelBytes / count;
        const whole = index ? value : type === GL.UNSIGNED_BYTE || type === GL.UNSIGNED_SHORT || type === GL.UNSIGNED_INT
          ? Math.round(clamp(value) * maxOf(type)) : Math.round((clamp(value) * (type === GL.BYTE ? 255 : type === GL.SHORT ? 65535 : 4294967295) - 1) / 2);
        switch (type) {
          case GL.BYTE: case GL.UNSIGNED_BYTE: view.setUint8(to, whole); break;
          case GL.SHORT: case GL.UNSIGNED_SHORT: view.setUint16(to, whole, little); break;
          case GL.INT: case GL.UNSIGNED_INT: view.setUint32(to, whole, little); break;
          default: view.setFloat32(to, value, little);
        }
      }
    }
  }
}

/** Colours that were read from a picture, as glReadPixels and glGetTexImage hand them out */
export function transferredColors(bytes: Uint8Array, transfer: Transfer | null, maps: Maps): Float32Array {
  const colors = Float32Array.from(bytes, value => value / 255);
  if (transfer && changesColor(transfer)) transferColor(colors, transfer, maps);
  return colors;
}
/** Stencil values or depths on their way */
export function transferValues(values: Float32Array, format: number, transfer: Transfer, maps: Maps): Float32Array {
  if (format === GL.DEPTH_COMPONENT) return values.map(value => value * transfer.depthScale + transfer.depthBias);
  return values.map(value => {
    const shifted = Math.floor(value * 2 ** transfer.indexShift) + transfer.indexOffset;
    return transfer.mapStencil ? lookUp(maps, GL.PIXEL_MAP_S_TO_S, shifted, true) : shifted;
  });
}
