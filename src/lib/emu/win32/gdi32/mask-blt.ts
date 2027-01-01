import type { Emulator } from '../../emulator';
import { ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER } from '../types';
import { readPixels } from './get-dibits';
import { sizeInPixels, toDrawing } from './scaling';
import type { BitmapInfo, DCInfo } from './types';

const SRCCOPY = 0x00CC0020, SET = 128;

/** MaskBlt and PlgBlt: copying the pixels that a monochrome bitmap chooses */
export function registerMaskBlt(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { memory } = emu, int = (i: number) => emu.readArg(i) | 0;
  const gdi = (name: string, ...args: number[]) => emu.callApi(`GDI32.DLL:${name}`, ...args);
  const fail = (error: number): 0 => { emu.lastError = error; return 0; };

  /** Runs `use` with device contexts of their own, each as large as the area */
  const withPictures = (hdc: number, count: number, width: number, height: number, use: (pictures: number[]) => void) => {
    const made = Array.from({ length: count }, () => {
      const dc = gdi('CreateCompatibleDC', hdc), bitmap = gdi('CreateCompatibleBitmap', hdc, width, height);
      return { dc, bitmap, before: gdi('SelectObject', dc, bitmap) };
    });
    use(made.map(({ dc }) => dc));
    for (const { dc, bitmap, before } of made) {
      gdi('SelectObject', dc, before);
      gdi('DeleteDC', dc);
      gdi('DeleteObject', bitmap);
    }
  };
  const pixelsOf = (hdc: number, width: number, height: number): Uint8ClampedArray => emu.getDC(hdc)!.ctx.getImageData(0, 0, width, height).data;
  /** Whether the mask has a 1 at a place; undefined when it is no bitmap of one bit per pixel */
  const maskOf = (handle: number): ((x: number, y: number) => boolean) | undefined => {
    const bitmap = emu.handles.getType(handle) === 'bitmap' ? emu.handles.get<BitmapInfo>(handle) : null;
    if (!bitmap?.monochrome) return undefined;
    const pixels = readPixels(emu, handle, bitmap), { width, height } = bitmap;
    return (x, y) => x >= 0 && y >= 0 && x < width && y < height && pixels[(y * width + x) * 4] >= SET;
  };
  const show = (hdc: number, dc: DCInfo, image: ImageData, x: number, y: number) => {
    const canvas = new OffscreenCanvas(image.width, image.height);
    canvas.getContext('2d')!.putImageData(image, 0, 0);
    dc.ctx.drawImage(canvas, x, y);
    emu.syncDCToCanvas(hdc);
  };

  // (dc, x, y, width, height, source, x, y, mask, x, y, operations); the second operation is for zeros in the mask
  gdi32.register('MaskBlt', 12, () => {
    const hdc = emu.readArg(0), dc = emu.getDC(hdc), source = emu.readArg(5), operations = emu.readArg(11);
    const [x, y, width, height] = [1, 2, 3, 4].map(int), [sx, sy] = [6, 7].map(int), [mx, my] = [9, 10].map(int);
    const foreground = operations & 0xFFFFFF, background = operations >>> 24 << 16;
    if (!dc || !emu.getDC(source)) return fail(ERROR_INVALID_HANDLE);
    if (!emu.readArg(8)) return gdi('BitBlt', hdc, x, y, width, height, source, sx, sy, foreground);
    const mask = maskOf(emu.readArg(8));
    if (!mask) return fail(ERROR_INVALID_PARAMETER);
    const { x: w, y: h } = sizeInPixels(dc, width, height), at = toDrawing(dc, x, y);
    if (w <= 0 || h <= 0) return 1;
    withPictures(hdc, 3, w, h, ([picture, ones, zeros]) => {
      gdi('StretchBlt', picture, 0, 0, w, h, source, sx, sy, width, height, SRCCOPY);
      for (const [result, operation] of [[ones, foreground], [zeros, background]]) {
        gdi('StretchBlt', result, 0, 0, w, h, hdc, x, y, width, height, SRCCOPY);
        const own = emu.getDC(result)!, { selectedBrush, brushOrgX, brushOrgY, textColor, bkColor } = dc;
        Object.assign(own, { selectedBrush, brushOrgX: (brushOrgX ?? 0) - at.x, brushOrgY: (brushOrgY ?? 0) - at.y, textColor, bkColor });
        gdi('BitBlt', result, 0, 0, w, h, picture, 0, 0, operation);
      }
      const image = new ImageData(w, h), a = pixelsOf(ones, w, h), b = pixelsOf(zeros, w, h);
      for (let row = 0, i = 0; row < h; row++) {
        for (let column = 0; column < w; column++, i += 4) {
          const from = mask(mx + Math.floor(column * width / w), my + Math.floor(row * height / h)) ? a : b;
          image.data.set([from[i], from[i + 1], from[i + 2], 255], i);
        }
      }
      show(hdc, dc, image, at.x, at.y);
    });
    return 1;
  });

  // (dc, upper left, upper right and lower left corner, source, x, y, width, height, mask, x, y)
  gdi32.register('PlgBlt', 10, () => {
    const hdc = emu.readArg(0), dc = emu.getDC(hdc), points = emu.readArg(1), source = emu.readArg(2), from = emu.getDC(source);
    const [sx, sy, width, height] = [3, 4, 5, 6].map(int), [mx, my] = [8, 9].map(int), mask = emu.readArg(7) ? maskOf(emu.readArg(7)) : () => true;
    if (!dc || !from) return fail(ERROR_INVALID_HANDLE);
    if (!points || !mask) return fail(ERROR_INVALID_PARAMETER);
    const [a, b, c] = [0, 8, 16].map(offset => toDrawing(dc, memory.readI32(points + offset), memory.readI32(points + offset + 4)));
    const right = { x: b.x - a.x, y: b.y - a.y }, down = { x: c.x - a.x, y: c.y - a.y }, area = right.x * down.y - right.y * down.x;
    const { x: w, y: h } = sizeInPixels(from, width, height);
    if (!area || w <= 0 || h <= 0) return area ? 1 : fail(ERROR_INVALID_PARAMETER);
    const xs = [a.x, b.x, c.x, b.x + down.x], ys = [a.y, b.y, c.y, b.y + down.y], left = Math.min(...xs), top = Math.min(...ys);
    const image = new ImageData(Math.max(...xs) - left, Math.max(...ys) - top);
    withPictures(hdc, 1, w, h, ([picture]) => {
      gdi('StretchBlt', picture, 0, 0, w, h, source, sx, sy, width, height, SRCCOPY);
      const pixels = pixelsOf(picture, w, h);
      for (let row = 0, i = 0; row < image.height; row++) {
        for (let column = 0; column < image.width; column++, i += 4) {
          const x = left + column + 0.5 - a.x, y = top + row + 0.5 - a.y, u = (x * down.y - y * down.x) / area, v = (right.x * y - right.y * x) / area;
          if (u < 0 || v < 0 || u >= 1 || v >= 1) continue;
          const px = Math.floor(u * w), py = Math.floor(v * h), at = (py * w + px) * 4;
          if (mask(mx + px, my + py)) image.data.set([pixels[at], pixels[at + 1], pixels[at + 2], 255], i);
        }
      }
    });
    show(hdc, dc, image, left, top);
    return 1;
  });
}
