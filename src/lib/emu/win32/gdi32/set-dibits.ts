import type { Emulator } from '../../emulator';
import { syncCanvasToDib } from '../../emu-window';
import { dibColors } from './dib-colors';
import { decodeDibRow, readMasks, strideOf } from './dib-pixels';
import { readPixels } from './get-dibits';
import type { BitmapInfo, DCInfo } from './types';

/** Replace the pixels of a bitmap, also where a DC has it selected */
export function writePixels(emu: Emulator, handle: number, bitmap: BitmapInfo, image: ImageData): void {
  const holders = emu.handles.findByType<DCInfo>('dc').map(([, dc]) => dc).filter(dc => dc.selectedBitmap === handle && dc.canvas !== emu.canvas);
  for (const { ctx } of [bitmap, ...holders]) ctx.putImageData(image, 0, 0);
  syncCanvasToDib(emu, { canvas: bitmap.canvas, ctx: bitmap.ctx, selectedBitmap: handle } as DCInfo);
}

export function registerSetDIBits(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { memory } = emu;

  gdi32.register('SetDIBits', 7, () => { // (hdc, bitmap, first line, lines, bits, BITMAPINFO, use of the color table)
    const [hdc, handle, first, count, bits, header, usage] = [0, 1, 2, 3, 4, 5, 6].map(i => emu.readArg(i));
    const bitmap = emu.handles.getType(handle) === 'bitmap' ? emu.handles.get<BitmapInfo>(handle)! : null;
    const masks = bits && header ? readMasks(memory, header) : undefined;
    if (!bitmap || !masks) return 0;
    const width = Math.abs(memory.readI32(header + 4)), height = memory.readI32(header + 8), depth = memory.readU16(header + 14);
    const stride = strideOf(width, depth), colors = dibColors(emu, hdc, header, usage), lines = Math.min(count, Math.abs(height) - first);
    const image = new ImageData(new Uint8ClampedArray(readPixels(emu, handle, bitmap)), bitmap.width, bitmap.height);
    for (let i = 0; i < lines; i++) {
      const y = height < 0 ? first + i : bitmap.height - 1 - first - i;
      if (y < 0 || y >= bitmap.height) continue;
      decodeDibRow(memory.slice(bits + i * stride, stride), 0, 0, Math.min(width, bitmap.width), depth, masks, colors, image.data, y * bitmap.width * 4);
    }
    if (bitmap.monochrome) for (let i = 0; i < image.data.length; i += 4) {
      const [r, g, b] = image.data.subarray(i, i + 3);
      image.data.fill(r + g + b >= 3 * 128 ? 255 : 0, i, i + 3);
    }
    writePixels(emu, handle, bitmap, image);
    return Math.max(0, lines);
  });
}
