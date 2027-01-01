import type { Emulator } from '../../emulator';
import { rvaToFileOffset } from '../../../pe/read';
import { decodeDib } from '../../../pe/decode-dib';
import type { BitmapInfo } from '../gdi32/types';
import { ERROR_FILE_NOT_FOUND } from '../types';
import { loadCursor } from './cursor';
import { loadIconImage, type IconInfo } from './icon';

const IMAGE_BITMAP = 0, IMAGE_ICON = 1, IMAGE_CURSOR = 2;
const LR_LOADFROMFILE = 0x0010, LR_CREATEDIBSECTION = 0x2000;
const BITMAP_SIGNATURE = 0x4D42, SIZEOF_BITMAPFILEHEADER = 14, SIZEOF_BITMAPCOREHEADER = 12;
const BI_RGB = 0, RT_BITMAP = 2;

/** Data URL of the smallest image, from 16 pixels up, of an icon resource of the program */
function iconDataUrl(emu: Emulator, resourceId: number): string | undefined {
  let dataUrl: string | undefined;
  if (resourceId && emu.peInfo && emu.arrayBuffer) {
    try {
      // Find the group icon resource containing this icon ID
      const RT_GROUP_ICON = 14, RT_ICON = 3;
      const groupType = emu.peInfo.resources?.find(r => r.typeId === RT_GROUP_ICON);
      const iconType = emu.peInfo.resources?.find(r => r.typeId === RT_ICON);
      if (groupType && iconType) {
        for (const ge of groupType.entries) {
          if (ge.id !== resourceId) continue;
          for (const lang of ge.languages) {
            const fileOff = rvaToFileOffset(lang.dataRva, emu.peInfo!.sections);
            const dv = new DataView(emu.arrayBuffer, fileOff, lang.dataSize);
            const idCount = dv.getUint16(4, true);
            // Build .ico file
            const iconEntries: { nID: number; grpOff: number; dataSize: number }[] = [];
            for (let i = 0; i < idCount; i++) {
              const off = 6 + i * 14;
              const dwBytes = dv.getUint32(off + 8, true);
              const nID = dv.getUint16(off + 12, true);
              iconEntries.push({ nID, grpOff: off, dataSize: dwBytes });
            }
            // Pick smallest icon (16x16 preferred)
            const headerSize = 6 + 16; // single-entry ico
            let bestIdx = 0;
            let bestSize = 999;
            for (let i = 0; i < idCount; i++) {
              const w = dv.getUint8(6 + i * 14) || 256;
              if (w <= bestSize && w >= 16) { bestSize = w; bestIdx = i; }
            }
            const chosen = iconEntries[bestIdx];
            const iconData = iconType.entries.find(e => e.id === chosen.nID);
            if (iconData) {
              const iconLang = iconData.languages[0];
              const iconOff = rvaToFileOffset(iconLang.dataRva, emu.peInfo!.sections);
              const icoSize = headerSize + iconLang.dataSize;
              const ico = new Uint8Array(icoSize);
              const icoDv = new DataView(ico.buffer);
              icoDv.setUint16(0, 0, true);
              icoDv.setUint16(2, 1, true); // type = icon
              icoDv.setUint16(4, 1, true); // count = 1
              // Copy GRPICONDIRENTRY (first 12 bytes)
              for (let j = 0; j < 12; j++) ico[6 + j] = dv.getUint8(chosen.grpOff + j);
              icoDv.setUint32(18, headerSize, true); // data offset
              ico.set(new Uint8Array(emu.arrayBuffer, iconOff, iconLang.dataSize), headerSize);
              // Convert to data URL
              let binary = '';
              for (let i = 0; i < ico.length; i++) binary += String.fromCharCode(ico[i]);
              dataUrl = 'data:image/x-icon;base64,' + btoa(binary);
            }
            break;
          }
          break;
        }
      }
    } catch (_e) { /* ignore extraction failures */ }
  }
  return dataUrl;
}

/** Bitmap object from a DIB; a DIB section also has its pixels in the program's memory. `bits`: where they are, right after the colors by default */
function createBitmap(emu: Emulator, dib: Uint8Array, section: boolean, bits?: number): number {
  const header = new DataView(dib.buffer, dib.byteOffset, dib.byteLength);
  const { width, height, canvas, ctx, imageData } = decodeDib(dib);
  const bitmap: BitmapInfo = { width, height, canvas, ctx, imageData };
  const headerSize = header.getUint32(0, true);
  if (section && headerSize > SIZEOF_BITMAPCOREHEADER && header.getUint32(16, true) === BI_RGB) {
    const bpp = header.getUint16(14, true), stride = Math.floor((width * bpp + 31) / 32) * 4;
    const colors = bpp <= 8 ? header.getUint32(32, true) || 1 << bpp : 0;
    const start = bits ?? headerSize + colors * 4;
    bitmap.dibBitsPtr = emu.allocHeap(stride * height);
    emu.memory.copyFrom(bitmap.dibBitsPtr, dib.subarray(start, start + stride * height));
    bitmap.dibBpp = bpp;
    bitmap.dibTopDown = header.getInt32(8, true) < 0;
    if (colors) bitmap.dibColorTable = Array.from({ length: colors }, (_, i) => header.getUint32(headerSize + i * 4, true));
  }
  return emu.handles.alloc('bitmap', bitmap);
}

/** The same from the contents of a .bmp file */
export function createBitmapFromFile(emu: Emulator, file: Uint8Array, section: boolean): number {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.length < SIZEOF_BITMAPFILEHEADER + SIZEOF_BITMAPCOREHEADER || view.getUint16(0, true) !== BITMAP_SIGNATURE) return 0;
  return createBitmap(emu, file.subarray(SIZEOF_BITMAPFILEHEADER), section, view.getUint32(10, true) - SIZEOF_BITMAPFILEHEADER);
}

/** DIB section from a bitmap resource */
function createSectionFromResource(emu: Emulator, instance: number, name: number): number {
  const kernel = (call: string, ...args: number[]) => emu.callApi(`KERNEL32.DLL:${call}`, ...args);
  const resource = kernel('FindResourceW', instance, name, RT_BITMAP);
  if (!resource) return 0;
  return createBitmap(emu, emu.memory.slice(kernel('LoadResource', instance, resource), kernel('SizeofResource', instance, resource)), true);
}

export function registerLoadImage(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  const loadFile = (name: string, section: boolean): number | undefined => {
    const path = emu.resolvePath(name), found = emu.fs.findFile(path, emu.additionalFiles);
    const fail = (): number => { emu.lastError = ERROR_FILE_NOT_FOUND; return 0; };
    if (!found) return fail();
    const complete = emu.suspendCall();
    emu.fs.fetchFileData(found, emu.additionalFiles, path).then(
      data => complete(() => (data ? createBitmapFromFile(emu, new Uint8Array(data), section) : fail())),
      () => complete(fail),
    );
    return undefined;
  };

  // LoadImage(instance, name, type, width, height, flags)
  const loadImage = (wide: boolean) => (): number | undefined => {
    const instance = emu.readArg(0), nameArg = emu.readArg(1), type = emu.readArg(2), flags = emu.readArg(5);
    const id = nameArg < 0x10000 ? nameArg : 0;
    const name = id || !nameArg ? '' : wide ? emu.memory.readUTF16String(nameArg) : emu.memory.readCString(nameArg);
    if (type === IMAGE_BITMAP) {
      if (flags & LR_LOADFROMFILE && name) return loadFile(name, (flags & LR_CREATEDIBSECTION) !== 0);
      if (flags & LR_CREATEDIBSECTION && (wide || id)) return createSectionFromResource(emu, instance, nameArg);
      const number = id || parseInt(name.replace(/^#/, ''));
      if (!number) return emu.loadBitmapResourceByName(name);
      const ofModule = instance && instance !== emu.pe.imageBase ? emu.loadBitmapResourceFromModule(instance, number) : 0;
      return ofModule || emu.loadBitmapResource(number);
    }
    if (type === IMAGE_ICON) {
      const image = loadIconImage(emu, instance, 'icon', id || name, emu.readArg(3) || undefined) ?? undefined;
      return emu.handles.alloc('icon', { resourceId: id, dataUrl: iconDataUrl(emu, id), image } satisfies IconInfo);
    }
    if (type === IMAGE_CURSOR) return loadCursor(emu, flags & LR_LOADFROMFILE ? 0 : instance, id || name);
    return 0;
  };
  user32.register('LoadImageA', 6, loadImage(false));
  user32.register('LoadImageW', 6, loadImage(true));
}
