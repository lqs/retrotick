import type { Emulator } from '../../emulator';
import type { BitmapInfo } from '../gdi32/types';
import { sizeInPixels, toDrawing } from '../gdi32/scaling';
import { combineMask, decodeIcon, type IconImage } from '../../../pe/decode-icon';
import { dibSectionPixels, syncCanvasToDib, syncDibToCanvas } from '../../emu-window';
import { findNEResource } from '../../ne-resources';
import { findResourceForModule } from '../kernel32/resource';

const RT_CURSOR = 1, RT_ICON = 3, RT_GROUP_CURSOR = 12, RT_GROUP_ICON = 14;
const SIZEOF_GROUP_HEADER = 6, SIZEOF_GROUP_ENTRY = 14, SIZEOF_HOTSPOT = 4;
const SM_CXICON = 32;
const DI_IMAGE = 0x0002, DI_NORMAL = 0x0003, DI_DEFAULTSIZE = 0x0008;

export type IconKind = 'icon' | 'cursor';
/** What an icon or cursor handle stands for; `css` is the browser's name for a cursor of the system */
export interface IconInfo { css?: string; image?: IconImage; resourceId?: number; dataUrl?: string }

/** The contents of a resource of the program, or of one of its DLLs */
function readResource(emu: Emulator, instance: number, type: number, name: number | string): Uint8Array | null {
  if (emu.isNE) {
    const wanted = typeof name === 'string' ? name.toUpperCase() : name;
    const found = findNEResource(emu, instance, entry => entry.typeID === type && (typeof wanted === 'string' ? entry.name?.toUpperCase() : entry.name ? 0 : entry.id) === wanted);
    return found && new Uint8Array(found.file, found.entry.fileOffset, found.entry.length);
  }
  const found = findResourceForModule(emu, instance, type, name);
  return found ? emu.memory.slice(found.imageBase + found.dataRva, found.dataSize).slice() : null;
}

/** The image of an icon or cursor resource nearest to a size, with the most colors */
export function loadIconImage(emu: Emulator, instance: number, kind: IconKind, name: number | string, size = SM_CXICON): IconImage | null {
  const cursor = kind === 'cursor';
  const id = typeof name === 'string' && /^#\d+$/.test(name) ? parseInt(name.slice(1)) : name;
  const group = readResource(emu, instance, cursor ? RT_GROUP_CURSOR : RT_GROUP_ICON, id);
  if (!group || group.length < SIZEOF_GROUP_HEADER) return null;
  const view = new DataView(group.buffer, group.byteOffset, group.byteLength);
  const count = Math.min(view.getUint16(4, true), Math.floor((group.length - SIZEOF_GROUP_HEADER) / SIZEOF_GROUP_ENTRY));
  const entries = Array.from({ length: count }, (_, i) => {
    const at = SIZEOF_GROUP_HEADER + i * SIZEOF_GROUP_ENTRY;
    const width = cursor ? view.getUint16(at, true) : view.getUint8(at) || 256;
    return { distance: Math.abs(width - size), bpp: view.getUint16(at + 6, true), id: view.getUint16(at + 12, true) };
  }).sort((a, b) => a.distance - b.distance || b.bpp - a.bpp);
  for (const entry of entries) {
    const data = readResource(emu, instance, cursor ? RT_CURSOR : RT_ICON, entry.id);
    if (!data) continue;
    if (!cursor) return decodeIcon(data);
    const hotspot = new DataView(data.buffer, data.byteOffset, SIZEOF_HOTSPOT);
    return decodeIcon(data.subarray(SIZEOF_HOTSPOT), hotspot.getUint16(0, true), hotspot.getUint16(2, true));
  }
  return null;
}

/** Icon or cursor from two one-bit images whose rows fill whole 16-bit words */
export function imageFromBits(width: number, height: number, hotspotX: number, hotspotY: number, and: Uint8Array, xor: Uint8Array): IconImage {
  const stride = ((width + 15) >> 4) * 2;
  const bit = (bits: Uint8Array, x: number, y: number): boolean => (bits[y * stride + (x >> 3)] >> (7 - (x & 7)) & 1) !== 0;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) pixels.fill(bit(xor, i % width, Math.floor(i / width)) ? 255 : 0, i * 4, i * 4 + 3).fill(255, i * 4 + 3, i * 4 + 4);
  return combineMask({ width, height, hotspotX, hotspotY, pixels, inverted: null }, (x, y) => bit(and, x, y));
}

/** Icon or cursor from bitmaps; without colors the mask has twice the height, with a second image below it */
export function imageFromBitmaps(emu: Emulator, mask: BitmapInfo, color: BitmapInfo | null | undefined, hotspotX: number, hotspotY: number): IconImage {
  const pixelsOf = (bitmap: BitmapInfo): ImageData =>
    dibSectionPixels(emu, bitmap) ?? bitmap.ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  const maskPixels = pixelsOf(mask).data;
  const { width } = color ?? mask, height = color ? color.height : mask.height >> 1;
  const pixels = color ? pixelsOf(color).data.slice() : maskPixels.slice(width * height * 4);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  return combineMask({ width, height, hotspotX, hotspotY, pixels, inverted: null },
    (x, y) => x < mask.width && y < mask.height && maskPixels[(y * mask.width + x) * 4] !== 0);
}

function paint(canvas: OffscreenCanvas | HTMLCanvasElement, width: number, height: number, pixels: Uint8ClampedArray): void {
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  const data = ctx.createImageData(width, height);
  data.data.set(pixels);
  ctx.putImageData(data, 0, 0);
}

/** CSS for a cursor. Browsers cannot invert what is behind it, so such pixels are black with a white edge. */
export function cursorCss({ width, height, hotspotX, hotspotY, pixels, inverted }: IconImage): string {
  if (typeof document === 'undefined') return 'default';
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width, height });
  const shown = pixels.slice();
  inverted?.forEach((set, i) => {
    if (!set) return;
    shown.set([0, 0, 0, 255], i * 4);
    const x = i % width, y = Math.floor(i / width);
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const nx = x + dx, ny = y + dy, j = ny * width + nx;
      if (nx >= 0 && ny >= 0 && nx < width && ny < height && !inverted[j] && !shown[j * 4 + 3]) shown.set([255, 255, 255, 255], j * 4);
    }
  });
  paint(canvas, width, height, shown);
  return `url(${canvas.toDataURL()}) ${hotspotX} ${hotspotY}, auto`;
}

/** Draws an icon at a position in logical units with a size in pixels */
export function drawIcon(emu: Emulator, hdc: number, x: number, y: number, handle: number, width: number, height: number): number {
  const dc = emu.getDC(hdc), type = emu.handles.getType(handle);
  if (!dc || (type !== 'icon' && type !== 'cursor')) return 0;
  const image = emu.handles.get<IconInfo>(handle)?.image;
  if (!image) return 1;
  ({ x, y } = toDrawing(dc, x, y));
  const draw = (pixels: Uint8ClampedArray): void => {
    const canvas = new OffscreenCanvas(image.width, image.height);
    paint(canvas, image.width, image.height, pixels);
    dc.ctx.drawImage(canvas, x, y, width || image.width, height || image.height);
  };
  syncDibToCanvas(emu, dc);
  draw(image.pixels);
  if (image.inverted) {
    const white = new Uint8ClampedArray(image.pixels.length);
    image.inverted.forEach((set, i) => { if (set) white.fill(255, i * 4, i * 4 + 4); });
    dc.ctx.globalCompositeOperation = 'difference';
    draw(white);
    dc.ctx.globalCompositeOperation = 'source-over';
  }
  syncCanvasToDib(emu, dc);
  emu.syncDCToCanvas(hdc);
  return 1;
}

export function registerIcon(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');
  const { memory } = emu;

  user32.register('DrawIcon', 4, () => // (hdc, x, y, icon)
    drawIcon(emu, emu.readArg(0), emu.readArg(1) | 0, emu.readArg(2) | 0, emu.readArg(3), SM_CXICON, SM_CXICON));
  user32.register('DrawIconEx', 9, () => { // (hdc, x, y, icon, width, height, step, brush, flags)
    const flags = emu.readArg(8), size = flags & DI_DEFAULTSIZE ? SM_CXICON : 0;
    if ((flags & DI_NORMAL) && !(flags & DI_IMAGE)) return 1; // only the mask
    const dc = emu.getDC(emu.readArg(0)), wanted = [emu.readArg(4), emu.readArg(5)] as const, pixels = dc ? sizeInPixels(dc, ...wanted) : { x: 0, y: 0 };
    return drawIcon(emu, emu.readArg(0), emu.readArg(1) | 0, emu.readArg(2) | 0, emu.readArg(3), pixels.x || size, pixels.y || size);
  });

  const shared = new Map<number | string, number>();
  const loadIcon = (wide: boolean) => (): number => {
    const instance = emu.readArg(0), nameArg = emu.readArg(1);
    const name = nameArg < 0x10000 ? nameArg : wide ? memory.readUTF16String(nameArg) : memory.readCString(nameArg);
    const key = `${instance}:${name}`;
    let handle = shared.get(key);
    if (!handle || !emu.handles.get(handle)) {
      const image = instance ? loadIconImage(emu, instance, 'icon', name) : null;
      handle = emu.handles.alloc('icon', { image: image ?? undefined } satisfies IconInfo);
      shared.set(key, handle);
    }
    return handle;
  };
  user32.register('LoadIconA', 2, loadIcon(false));
  user32.register('LoadIconW', 2, loadIcon(true));

  user32.register('CreateCursor', 7, () => { // (instance, hotspotX, hotspotY, width, height, andPlane, xorPlane)
    const [, hotspotX, hotspotY, width, height, and, xor] = [0, 1, 2, 3, 4, 5, 6].map(i => emu.readArg(i));
    if (!width || !height || !and || !xor) return 0;
    const size = ((width + 15) >> 4) * 2 * height;
    const image = imageFromBits(width, height, hotspotX, hotspotY, memory.slice(and, size), memory.slice(xor, size));
    return emu.handles.alloc('cursor', { image } satisfies IconInfo);
  });
  user32.register('CreateIconIndirect', 1, () => { // ICONINFO: isIcon, hotspotX, hotspotY, mask, color
    const [isIcon, hotspotX, hotspotY, hMask, hColor] = [0, 1, 2, 3, 4].map(i => memory.readU32(emu.readArg(0) + i * 4));
    const mask = emu.handles.get<BitmapInfo>(hMask);
    if (!mask?.ctx) return 0;
    const image = imageFromBitmaps(emu, mask, emu.handles.get<BitmapInfo>(hColor), hotspotX, hotspotY);
    return emu.handles.alloc(isIcon ? 'icon' : 'cursor', { image } satisfies IconInfo);
  });
}
