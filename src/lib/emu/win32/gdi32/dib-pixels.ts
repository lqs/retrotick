import type { Emulator } from '../../emulator';

const BI_RGB = 0, BI_BITFIELDS = 3;
const SIZEOF_BITMAPINFOHEADER = 40;

/** Bits of the red, green and blue of a 16-bit pixel */
export type ColorMasks = [number, number, number];
const MASKS_555: ColorMasks = [0x7C00, 0x03E0, 0x001F];

export const strideOf = (width: number, bpp: number): number => Math.floor((width * bpp + 31) / 32) * 4;

/** Masks of a DIB's pixels, given its BITMAPINFO; undefined for a compression that is not supported */
export function readMasks(memory: Emulator['memory'], bmi: number): ColorMasks | undefined {
  const compression = memory.readU32(bmi + 16);
  if (compression === BI_RGB) return MASKS_555;
  if (compression !== BI_BITFIELDS) return undefined;
  const [r, g, b] = [0, 4, 8].map(offset => memory.readU32(bmi + SIZEOF_BITMAPINFOHEADER + offset));
  return [r, g, b];
}

const expanded = new Map<number, Uint8Array>();

/** The 8-bit value of a channel for each 16-bit pixel */
function channelTable(mask: number): Uint8Array {
  let table = expanded.get(mask);
  if (!table) {
    const shift = mask ? 31 - Math.clz32(mask & -mask) : 0, max = mask >>> shift;
    table = Uint8Array.from({ length: 0x10000 }, (_, pixel) => (max ? Math.round((((pixel & mask) >>> shift) * 255) / max) : 0));
    expanded.set(mask, table);
  }
  return table;
}

/** Decode `count` pixels from `x` on of a row at `start` into RGBA; `palette` holds 0xRRGGBB */
export function decodeDibRow(
  raw: Uint8Array, start: number, x: number, count: number, bpp: number, masks: ColorMasks | undefined, palette: number[],
  px: Uint8ClampedArray, offset: number,
): void {
  const [red, green, blue] = bpp === 16 ? (masks ?? MASKS_555).map(channelTable) : [];
  for (let i = 0; i < count; i++, offset += 4) {
    const at = x + i;
    px[offset + 3] = 255;
    if (bpp >= 24) {
      const from = start + at * (bpp >> 3);
      px[offset] = raw[from + 2]; px[offset + 1] = raw[from + 1]; px[offset + 2] = raw[from];
    } else if (bpp === 16) {
      const pixel = raw[start + at * 2] | (raw[start + at * 2 + 1] << 8);
      px[offset] = red[pixel]; px[offset + 1] = green[pixel]; px[offset + 2] = blue[pixel];
    } else {
      const perByte = 8 / bpp, byte = raw[start + Math.floor(at / perByte)];
      const color = palette[(byte >> (8 - bpp - (at % perByte) * bpp)) & ((1 << bpp) - 1)] ?? 0;
      px[offset] = (color >> 16) & 0xFF; px[offset + 1] = (color >> 8) & 0xFF; px[offset + 2] = color & 0xFF;
    }
  }
}

/** Encode a row of RGBA pixels with 16, 24 or 32 bits each */
export function encodeDibRow(px: Uint8ClampedArray, offset: number, count: number, bpp: number, masks: ColorMasks | undefined, raw: Uint8Array, start: number): void {
  const channels = (masks ?? MASKS_555).map(mask => ({ mask, shift: 24 - Math.clz32(mask) }));
  for (let i = 0; i < count; i++, offset += 4) {
    if (bpp === 16) {
      let pixel = 0;
      channels.forEach(({ mask, shift }, c) => { pixel |= (shift >= 0 ? px[offset + c] << shift : px[offset + c] >> -shift) & mask; });
      raw[start + i * 2] = pixel & 0xFF; raw[start + i * 2 + 1] = pixel >> 8;
      continue;
    }
    const to = start + i * (bpp >> 3);
    raw[to] = px[offset + 2]; raw[to + 1] = px[offset + 1]; raw[to + 2] = px[offset];
    if (bpp === 32) raw[to + 3] = 255;
  }
}

const SIZEOF_BITMAPCOREHEADER = 12;

/**
 * A DIB as a file has it, header, colors and pixels in one: the pixels follow the colors, or are elsewhere.
 * `table`: the colors as 0xRRGGBB, where those in memory may be numbers of a palette (`usesPalette`)
 */
export function packedDib(emu: Emulator, header: number, bits = 0, table: number[] = [], usesPalette = false): Uint8Array {
  const { memory } = emu, size = memory.readU32(header), core = size === SIZEOF_BITMAPCOREHEADER;
  const width = core ? memory.readU16(header + 4) : Math.abs(memory.readI32(header + 4));
  const height = core ? memory.readU16(header + 6) : Math.abs(memory.readI32(header + 8));
  const depth = memory.readU16(header + (core ? 10 : 14)), used = core ? 0 : memory.readU32(header + 32);
  const masks = !core && size === 40 && memory.readU32(header + 16) === BI_BITFIELDS ? 12 : 0;
  const colors = used || (depth <= 8 ? 1 << depth : 0), start = size + masks + colors * (core ? 3 : 4);
  const pixels = (!core && memory.readU32(header + 20)) || strideOf(width, depth) * height;
  const dib = new Uint8Array(start + pixels);
  dib.set(memory.slice(header, start));
  const inMemory = usesPalette ? size + masks + colors * 2 : start;
  table.forEach((color, i) => dib.set([color & 0xFF, (color >> 8) & 0xFF, color >> 16], size + masks + i * (core ? 3 : 4)));
  dib.set(memory.slice(bits || header + inMemory, pixels), start);
  return dib;
}
