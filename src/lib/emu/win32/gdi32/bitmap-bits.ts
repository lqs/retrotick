import type { Emulator } from '../../emulator';
import { deviceDepth, paletteIndex, SYSTEM_PALETTE } from '../../device-palette';
import type { BitmapInfo } from './types';
import { writePixels } from './set-dibits';
import { readPixels } from './get-dibits';

/** Pixels of device-dependent bitmaps: one bit each, or as many as on the screen (8 or 32). Lines are of even length. */
export function registerBitmapBits(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { memory } = emu;
  const size = deviceDepth(emu) / 8, indexed = size === 1;
  const lineSize = (bitmap: BitmapInfo) => Math.ceil(bitmap.width * (bitmap.monochrome ? 1 : size * 8) / 16) * 2;

  gdi32.register('GetBitmapBits', 3, () => { // (bitmap, size, buffer)
    const handle = emu.readArg(0), bitmap = emu.handles.get<BitmapInfo>(handle), buffer = emu.readArg(2);
    if (!bitmap) return 0;
    const line = lineSize(bitmap), out = new Uint8Array(line * bitmap.height);
    if (!buffer) return out.length;
    const pixels = readPixels(emu, handle, bitmap);
    for (let y = 0, at = 0; y < bitmap.height; y++) {
      for (let x = 0; x < bitmap.width; x++, at += 4) {
        if (bitmap.monochrome) { if (pixels[at] >= 128) out[y * line + (x >> 3)] |= 0x80 >> (x & 7); }
        else if (indexed) out[y * line + x] = paletteIndex(pixels[at], pixels[at + 1], pixels[at + 2]);
        else out.set([pixels[at + 2], pixels[at + 1], pixels[at], 0], y * line + x * size);
      }
    }
    const count = Math.min(emu.readArg(1), out.length);
    memory.copyFrom(buffer, out.subarray(0, count));
    return count;
  });

  gdi32.register('SetBitmapBits', 3, () => { // (bitmap, size, bits)
    const handle = emu.readArg(0), bitmap = emu.handles.get<BitmapInfo>(handle);
    if (!bitmap) return 0;
    const line = lineSize(bitmap), count = Math.min(emu.readArg(1), line * bitmap.height), bits = memory.slice(emu.readArg(2), count);
    const image = new ImageData(new Uint8ClampedArray(readPixels(emu, handle, bitmap)), bitmap.width, bitmap.height);
    for (let y = 0, at = 0; y < bitmap.height; y++) {
      for (let x = 0; x < bitmap.width; x++, at += 4) {
        const from = y * line + (bitmap.monochrome ? x >> 3 : x * size);
        if (from >= count) continue;
        const white = bits[from] & (0x80 >> (x & 7)) ? 255 : 0, color = SYSTEM_PALETTE[bits[from]];
        image.data.set(bitmap.monochrome ? [white, white, white, 255] : indexed ? [color >> 16, (color >> 8) & 0xFF, color & 0xFF, 255] : [bits[from + 2], bits[from + 1], bits[from], 255], at);
      }
    }
    writePixels(emu, handle, bitmap, image);
    return count;
  });

  const writeSize = (at: number, bitmap: BitmapInfo) => {
    if (!at) return;
    memory.writeU32(at, bitmap.dimX ?? 0);
    memory.writeU32(at + 4, bitmap.dimY ?? 0);
  };
  gdi32.register('GetBitmapDimensionEx', 2, () => {
    const bitmap = emu.handles.get<BitmapInfo>(emu.readArg(0));
    if (bitmap) writeSize(emu.readArg(1), bitmap);
    return bitmap ? 1 : 0;
  });
  gdi32.register('SetBitmapDimensionEx', 4, () => { // (bitmap, width, height, old size)
    const bitmap = emu.handles.get<BitmapInfo>(emu.readArg(0));
    if (!bitmap) return 0;
    writeSize(emu.readArg(3), bitmap);
    bitmap.dimX = emu.readArg(1) | 0;
    bitmap.dimY = emu.readArg(2) | 0;
    return 1;
  });
}
