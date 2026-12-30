import type { Emulator } from '../../emulator';
import type { BitmapInfo, DCInfo } from './types';
import { readPixels } from './get-dibits';

const SCREEN_BYTES = 4;

/** Pixels of device-dependent bitmaps: one bit each, or 32 as on the screen. Lines are of even length. */
export function registerBitmapBits(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { memory } = emu;
  const lineSize = (bitmap: BitmapInfo) => (bitmap.monochrome ? Math.ceil(bitmap.width / 16) * 2 : bitmap.width * SCREEN_BYTES);

  gdi32.register('GetBitmapBits', 3, () => { // (bitmap, size, buffer)
    const handle = emu.readArg(0), bitmap = emu.handles.get<BitmapInfo>(handle), buffer = emu.readArg(2);
    if (!bitmap) return 0;
    const line = lineSize(bitmap), out = new Uint8Array(line * bitmap.height);
    if (!buffer) return out.length;
    const pixels = readPixels(emu, handle, bitmap);
    for (let y = 0, at = 0; y < bitmap.height; y++) {
      for (let x = 0; x < bitmap.width; x++, at += 4) {
        if (bitmap.monochrome) { if (pixels[at] >= 128) out[y * line + (x >> 3)] |= 0x80 >> (x & 7); }
        else out.set([pixels[at + 2], pixels[at + 1], pixels[at], 0], y * line + x * SCREEN_BYTES);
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
        const from = y * line + (bitmap.monochrome ? x >> 3 : x * SCREEN_BYTES);
        if (from >= count) continue;
        const white = bits[from] & (0x80 >> (x & 7)) ? 255 : 0;
        image.data.set(bitmap.monochrome ? [white, white, white, 255] : [bits[from + 2], bits[from + 1], bits[from], 255], at);
      }
    }
    const holders = emu.handles.findByType<DCInfo>('dc').map(([, dc]) => dc).filter(dc => dc.selectedBitmap === handle && dc.canvas !== emu.canvas);
    for (const { ctx } of [bitmap, ...holders]) ctx.putImageData(image, 0, 0);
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
