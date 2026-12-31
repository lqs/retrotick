import type { Emulator, Win16Module } from '../../emulator';
import { SYSTEM_PALETTE } from '../../device-palette';
import { combineMask, decodeIcon, type IconImage } from '../../../pe/decode-icon';
import { decodeDibRow } from '../../win32/gdi32/dib-pixels';
import { drawIcon, imageFromBits, loadIconImage, type IconInfo } from '../../win32/user32/icon';

// Win16 USER module — Icons and cursors

const ICON_SIZE = 32, SIZEOF_GROUP_HEADER = 6, SIZEOF_GROUP_ENTRY = 14, ENTRY_DEPTH = 6, ENTRY_ID = 12;
const COPIED = ['icon', 'cursor'];

export function registerWin16UserIcon(emu: Emulator, user: Win16Module): void {
  const { memory } = emu;
  const lineSize = (width: number, depth: number) => Math.ceil(width * depth / 16) * 2;

  /** An image from the pixels of the screen, whose lines are of even length, and a mask of single bits */
  const imageFrom = (width: number, height: number, depth: number, and: number, xor: number, hotspotX = 0, hotspotY = 0): IconImage => {
    const maskLine = lineSize(width, 1), mask = memory.slice(and, maskLine * height).slice(), line = lineSize(width, depth), bits = memory.slice(xor, line * height).slice();
    if (depth === 1) return imageFromBits(width, height, hotspotX, hotspotY, mask, bits);
    const pixels = new Uint8ClampedArray(width * height * 4), colors = [...SYSTEM_PALETTE];
    for (let y = 0; y < height; y++) decodeDibRow(bits, y * line, 0, width, depth, undefined, colors, pixels, y * width * 4);
    return combineMask({ width, height, hotspotX, hotspotY, pixels, inverted: null }, (x, y) => ((mask[y * maskLine + (x >> 3)] >> (7 - (x & 7))) & 1) !== 0);
  };
  const create = (type: string, image: IconImage) => emu.handles.alloc(type, { image } satisfies IconInfo);

  const shared = new Map<string, number>();
  user.register('LoadIcon', 6, () => { // (instance, name)
    const [instance, nameArg] = emu.readPascalArgs16([2, 4]), name = nameArg < 0x10000 ? nameArg : memory.readCString(nameArg), key = `${instance}:${name}`;
    let handle = shared.get(key);
    if (!handle || !emu.handles.get(handle)) {
      const image = instance ? loadIconImage(emu, instance, 'icon', name) : null;
      if (instance && !image) return 0;
      shared.set(key, handle = emu.handles.alloc('icon', { image: image ?? undefined } satisfies IconInfo));
    }
    return handle;
  }, 174);
  user.register('DrawIcon', 8, () => {
    const [hdc, x, y, icon] = emu.readPascalArgs16([2, 2, 2, 2]);
    return drawIcon(emu, hdc, x << 16 >> 16, y << 16 >> 16, icon, ICON_SIZE, ICON_SIZE);
  }, 84);

  user.register('CreateIcon', 18, () => { // (instance, width, height, planes, bits per pixel, mask, pixels)
    const [, width, height, planes, depth, and, xor] = emu.readPascalArgs16([2, 2, 2, 2, 2, 4, 4]);
    return width && height && and && xor ? create('icon', imageFrom(width, height, (planes & 0xFF) * (depth & 0xFF), and, xor)) : 0;
  }, 407);
  user.register('CreateCursor', 18, () => { // (instance, hotspotX, hotspotY, width, height, mask, pixels)
    const [, hotspotX, hotspotY, width, height, and, xor] = emu.readPascalArgs16([2, 2, 2, 2, 2, 4, 4]);
    return width && height && and && xor ? create('cursor', imageFrom(width, height, 1, and, xor, hotspotX, hotspotY)) : 0;
  }, 406);
  user.register('CreateCursorIconIndirect', 14, () => { // (instance, CURSORICONINFO, mask, pixels)
    const [, info, and, xor] = emu.readPascalArgs16([2, 4, 4, 4]);
    if (!info || !and || !xor) return 0;
    const [hotspotX, hotspotY, width, height] = [0, 2, 4, 6].map(offset => memory.readU16(info + offset));
    return create('icon', imageFrom(width, height, memory.readU8(info + 10) * memory.readU8(info + 11), and, xor, hotspotX, hotspotY));
  }, 408);

  user.register('GetIconID', 6, () => { // (directory of images in global memory, type of resource): the best image
    const at = emu.cpu.segBase(emu.readPascalArgs16([2, 4])[0]), images = Array.from({ length: memory.readU16(at + 4) }, (_, i) => at + SIZEOF_GROUP_HEADER + i * SIZEOF_GROUP_ENTRY);
    const rank = (entry: number) => -Math.abs((memory.readU8(entry) || 256) - ICON_SIZE) * 0x100 + memory.readU16(entry + ENTRY_DEPTH);
    const best = images.sort((a, b) => rank(b) - rank(a))[0];
    return best ? memory.readU16(best + ENTRY_ID) : 0;
  }, 455);
  user.register('LoadIconHandler', 4, () => { // (image in global memory, format of Windows 3)
    const [handle] = emu.readPascalArgs16([2, 2]), at = emu.cpu.segBase(handle);
    const width = memory.readU32(at + 4), height = memory.readU32(at + 8) / 2, depth = memory.readU16(at + 14), padded = (bits: number) => Math.ceil(width * bits / 32) * 4;
    const size = memory.readU32(at) + (depth <= 8 ? 4 << depth : 0) + (padded(depth) + padded(1)) * height;
    const image = decodeIcon(memory.slice(at, size).slice());
    return image ? create('icon', image) : 0;
  }, 456);
  user.register('DumpIcon', 14, () => { // (icon, its size, addresses of the pixels and of the mask): not in memory
    return 0;
  }, 459);

  const copy = () => { // (instance, handle)
    const [, handle] = emu.readPascalArgs16([2, 2]), type = emu.handles.getType(handle) ?? '';
    return COPIED.includes(type) ? emu.handles.alloc(type, { ...emu.handles.get<IconInfo>(handle) }) : 0;
  };
  user.register('CopyIcon', 4, copy, 368);
  user.register('CopyCursor', 4, copy, 369);
  const destroy = () => {
    const handle = emu.readArg16(0);
    if (!COPIED.includes(emu.handles.getType(handle) ?? '')) return 0;
    if (![...shared.values()].includes(handle)) emu.handles.free(handle);
    return 1;
  };
  user.register('DestroyIcon', 2, destroy, 457);
  user.register('DestroyCursor', 2, destroy, 458);
}
