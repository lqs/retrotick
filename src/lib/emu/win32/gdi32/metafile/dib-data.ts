import type { Emulator } from '../../../emulator';
import { dibHeaderSize, dibImageSize, SIZEOF_BITMAPINFOHEADER, withScratch } from './format';

const OBJ_BITMAP = 7, BI_RGB = 0, DIB_DEPTH = 24, DIB_RGB_COLORS = 0;

/** The picture on a canvas as a DIB */
export function canvasDib(canvas: OffscreenCanvas | HTMLCanvasElement): Uint8Array {
  const { width, height } = canvas, line = ((width * DIB_DEPTH + 31) >> 5) * 4, dib = new Uint8Array(SIZEOF_BITMAPINFOHEADER + line * height);
  const view = new DataView(dib.buffer), { data } = (canvas as OffscreenCanvas).getContext('2d')!.getImageData(0, 0, width, height);
  [SIZEOF_BITMAPINFOHEADER, width, height, 1 | (DIB_DEPTH << 16), BI_RGB, line * height].forEach((value, i) => view.setUint32(i * 4, value, true));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4;
      dib.set([data[from + 2], data[from + 1], data[from]], SIZEOF_BITMAPINFOHEADER + (height - 1 - y) * line + x * 3);
    }
  }
  return dib;
}

/** A bitmap as a DIB */
export function bitmapDib(emu: Emulator, handle: number): Uint8Array | null {
  const { memory } = emu, gdi = (name: string, ...args: number[]) => emu.callApi(`GDI32.DLL:${name}`, ...args);
  if (gdi('GetObjectType', handle) !== OBJ_BITMAP) return null;
  const [width, height] = withScratch(emu, 24, at => (gdi('GetObjectA', handle, 24, at), [memory.readU32(at + 4), memory.readU32(at + 8)]));
  const line = ((width * DIB_DEPTH + 31) >> 5) * 4, size = SIZEOF_BITMAPINFOHEADER + line * height;
  return withScratch(emu, size, at => {
    memory.copyFrom(at, new Uint8Array(SIZEOF_BITMAPINFOHEADER));
    [SIZEOF_BITMAPINFOHEADER, width, height, 1 | (DIB_DEPTH << 16), BI_RGB, line * height].forEach((value, i) => memory.writeU32(at + i * 4, value));
    const dc = gdi('CreateCompatibleDC', 0);
    const lines = gdi('GetDIBits', dc, handle, 0, height, at + SIZEOF_BITMAPINFOHEADER, at, DIB_RGB_COLORS);
    gdi('DeleteDC', dc);
    return lines ? memory.slice(at, size) : null;
  });
}

/** A DIB of the program, whose header and pixels may lie apart */
export function programDib(emu: Emulator, info: number, bits: number, usage: number): Uint8Array {
  const header = emu.memory.slice(info, dibHeaderSize(emu, info, usage)), pixels = emu.memory.slice(bits, dibImageSize(emu, info));
  const all = new Uint8Array(header.length + pixels.length);
  all.set(header);
  all.set(pixels, header.length);
  return all;
}
