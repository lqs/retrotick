import type { Emulator } from '../../emulator';
import type { BitmapInfo, DCInfo } from './types';
import { syncDibToCanvas } from '../../emu-window';
import { BI_BITFIELDS, BI_RGB, DIB_PAL_COLORS, SIZEOF_BITMAPINFOHEADER } from '../types';

type RGB = [number, number, number];

const LEVELS = [0x00, 0x33, 0x66, 0x99, 0xCC, 0xFF];
const VGA_COLORS: RGB[] = [
  [0, 0, 0], [128, 0, 0], [0, 128, 0], [128, 128, 0], [0, 0, 128], [128, 0, 128], [0, 128, 128], [192, 192, 192],
  [128, 128, 128], [255, 0, 0], [0, 255, 0], [255, 255, 0], [0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
];

/** Colour table for a DIB of 1, 4 or 8 bits per pixel: the bitmap's own if it has one of that depth */
function colorTableFor(bmp: BitmapInfo, bpp: number): RGB[] {
  const size = 1 << bpp;
  if (bmp.dibBpp === bpp && bmp.dibColorTable) {
    return Array.from({ length: size }, (_, i) => {
      const c = bmp.dibColorTable![i] ?? 0;
      return [(c >> 16) & 0xFF, (c >> 8) & 0xFF, c & 0xFF] as RGB;
    });
  }
  if (bpp === 1) return [[0, 0, 0], [255, 255, 255]];
  const table = VGA_COLORS.slice();
  if (bpp === 8) for (const b of LEVELS) for (const g of LEVELS) for (const r of LEVELS) table.push([r, g, b]);
  while (table.length < size) table.push([0, 0, 0]);
  return table;
}

function nearestIndex(table: RGB[], r: number, g: number, b: number): number {
  let best = 0, bestDistance = Infinity;
  for (let i = 0; i < table.length; i++) {
    const [tr, tg, tb] = table[i];
    const d = (tr - r) ** 2 + (tg - g) ** 2 + (tb - b) ** 2;
    if (d < bestDistance) { best = i; bestDistance = d; if (!d) break; }
  }
  return best;
}

/** Current pixels of a bitmap, which live in the DC while it is selected into one */
export function readPixels(emu: Emulator, hbm: number, bmp: BitmapInfo): Uint8ClampedArray {
  const holder = emu.handles.findByType<DCInfo>('dc').map(([, dc]) => dc)
    .find(dc => dc.selectedBitmap === hbm && dc.canvas !== emu.canvas
      && dc.canvas.width === bmp.width && dc.canvas.height === bmp.height);
  const source = holder ?? { canvas: bmp.canvas, ctx: bmp.ctx, selectedBitmap: hbm } as DCInfo;
  syncDibToCanvas(emu, source);
  return source.ctx.getImageData(0, 0, bmp.width, bmp.height).data;
}

/** One row of pixels in the format of the DIB */
function encodeRow(
  px: Uint8ClampedArray, offset: number, width: number, bpp: number, is565: boolean, row: Uint8Array,
  toIndex: (r: number, g: number, b: number) => number,
): void {
  for (let x = 0, i = offset; x < width; x++, i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    if (bpp >= 24) {
      const at = x * (bpp >> 3);
      row[at] = b; row[at + 1] = g; row[at + 2] = r;
    } else if (bpp === 16) {
      const v = is565 ? ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3) : ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      row[x * 2] = v & 0xFF; row[x * 2 + 1] = v >> 8;
    } else {
      const perByte = 8 / bpp;
      row[Math.floor(x / perByte)] |= toIndex(r, g, b) << (8 - bpp - (x % perByte) * bpp);
    }
  }
}

export function registerGetDIBits(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  // GetDIBits(hdc, hbm, start, cLines, lpvBits, lpbmi, usage)
  gdi32.register('GetDIBits', 7, () => {
    const hbm = emu.readArg(1);
    const start = emu.readArg(2);
    const count = emu.readArg(3);
    const bits = emu.readArg(4);
    const bmi = emu.readArg(5);
    const usage = emu.readArg(6);
    const mem = emu.memory;
    const bmp = emu.handles.getType(hbm) === 'bitmap' ? emu.handles.get<BitmapInfo>(hbm) : null;
    if (!bmp || !bmi) return 0;
    const headerSize = mem.readU32(bmi);
    if (headerSize < SIZEOF_BITMAPINFOHEADER) return 0;

    const wanted = mem.readU16(bmi + 14);
    const bpp = wanted || (bmp.monochrome ? 1 : bmp.dibBpp ?? emu.screenBpp);
    if (![1, 4, 8, 16, 24, 32].includes(bpp)) return 0;
    const strideOf = (width: number) => Math.floor((width * bpp + 31) / 32) * 4;

    if (!bits) {
      mem.writeU32(bmi + 4, bmp.width);
      mem.writeU32(bmi + 8, bmp.height);
      mem.writeU16(bmi + 12, 1); // biPlanes
      mem.writeU16(bmi + 14, bpp);
      if (!wanted) for (const field of [16, 24, 28, 32, 36]) mem.writeU32(bmi + field, 0);
      mem.writeU32(bmi + 20, strideOf(bmp.width) * bmp.height);
      if (!wanted) return bmp.height; // only the header was asked for
    }

    const compression = mem.readU32(bmi + 16);
    const bitfields = compression === BI_BITFIELDS && (bpp === 16 || bpp === 32);
    if (compression !== BI_RGB && !bitfields) return 0;
    const extra = bmi + headerSize;
    if (bitfields) {
      const masks = bpp === 16 ? [0xF800, 0x07E0, 0x001F] : [0xFF0000, 0x00FF00, 0x0000FF];
      masks.forEach((mask, i) => mem.writeU32(extra + i * 4, mask));
    }
    const table = bpp <= 8 ? colorTableFor(bmp, bpp) : [];
    table.forEach(([r, g, b], i) => {
      if (usage === DIB_PAL_COLORS) mem.writeU16(extra + i * 2, i);
      else mem.writeU32(extra + i * 4, (r << 16) | (g << 8) | b);
    });
    if (!bits) return bmp.height;

    const width = Math.abs(mem.readI32(bmi + 4));
    const topDown = mem.readI32(bmi + 8) < 0;
    const stride = strideOf(width);
    const lines = Math.max(0, Math.min(count, bmp.height - start));
    const px = readPixels(emu, hbm, bmp);
    const cache = new Map<number, number>();
    const toIndex = (r: number, g: number, b: number) => {
      const key = (r << 16) | (g << 8) | b;
      let index = cache.get(key);
      if (index === undefined) cache.set(key, index = nearestIndex(table, r, g, b));
      return index;
    };
    // The buffer begins with the first line asked for, whatever its number
    for (let i = 0; i < lines; i++) {
      const y = topDown ? start + i : bmp.height - 1 - start - i;
      const row = new Uint8Array(stride);
      encodeRow(px, y * bmp.width * 4, Math.min(width, bmp.width), bpp, bitfields, row, toIndex);
      mem.copyFrom(bits + i * stride, row);
    }
    mem.writeU32(bmi + 20, stride * Math.abs(mem.readI32(bmi + 8)));
    return lines;
  });
}
