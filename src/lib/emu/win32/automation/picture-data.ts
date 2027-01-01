import type { Emulator } from '../../emulator';
import { decodeIcon } from '../../../pe/decode-icon';
import { createBitmapFromFile } from '../user32/load-image';
import type { IconInfo } from '../user32/icon';
import { PLACEABLE_HEADER_SIZE, PLACEABLE_KEY } from '../gdi32/metafile/format';
import { HIMETRIC_INCH } from './constants';

export const PICTYPE = { UNINITIALIZED: -1, NONE: 0, BITMAP: 1, METAFILE: 2, ICON: 3, ENHMETAFILE: 4 } as const;
export const PIXELS_INCH = 96;

/** What a picture shows. Metafiles have a size in hundredths of a millimetre, the others in pixels */
export interface Content { type: number; handle: number; width: number; height: number }

const SIZEOF_ICONDIR = 6, SIZEOF_ICONDIRENTRY = 16, RES_ICON = 1, RES_CURSOR = 2, SM_CXICON = 32;
const BITMAP_MAGIC = 0x4D42, GIF_MAGIC = 0x4947, JPEG_MAGIC = 0xD8FF;

/** The image of an icon file nearest to the usual size */
function readIcon(emu: Emulator, file: Uint8Array, view: DataView): Content | null {
  const cursor = view.getUint16(2, true) === RES_CURSOR;
  const count = Math.min(view.getUint16(4, true), Math.floor((file.length - SIZEOF_ICONDIR) / SIZEOF_ICONDIRENTRY));
  const entries = Array.from({ length: count }, (_, i) => SIZEOF_ICONDIR + i * SIZEOF_ICONDIRENTRY)
    .sort((a, b) => Math.abs((file[a] || 256) - SM_CXICON) - Math.abs((file[b] || 256) - SM_CXICON));
  for (const at of entries) {
    const start = view.getUint32(at + 12, true), image = decodeIcon(file.subarray(start, start + view.getUint32(at + 8, true)),
      cursor ? view.getUint16(at + 4, true) : 0, cursor ? view.getUint16(at + 6, true) : 0);
    if (image) return { type: PICTYPE.ICON, handle: emu.handles.alloc(cursor ? 'cursor' : 'icon', { image } satisfies IconInfo), width: image.width, height: image.height };
  }
  return null;
}

function readMetafile(emu: Emulator, file: Uint8Array, view: DataView): Content | null {
  const at = emu.allocHeap(file.length);
  emu.memory.copyFrom(at, file.subarray(PLACEABLE_HEADER_SIZE));
  const handle = emu.callApi('GDI32.DLL:SetMetaFileBitsEx', file.length - PLACEABLE_HEADER_SIZE, at);
  emu.heapAllocSizes.delete(at);
  const [left, top, right, bottom] = [6, 8, 10, 12].map(offset => view.getInt16(offset, true)), inch = view.getUint16(14, true) || PIXELS_INCH;
  const size = (from: number, to: number) => Math.round(Math.abs(to - from) * HIMETRIC_INCH / inch);
  return handle ? { type: PICTYPE.METAFILE, handle, width: size(left, right), height: size(top, bottom) } : null;
}

const readBitmap = (emu: Emulator, file: Uint8Array): Content | null => {
  const handle = createBitmapFromFile(emu, file, true), bitmap = emu.handles.get<{ width: number; height: number }>(handle);
  return handle && bitmap ? { type: PICTYPE.BITMAP, handle, width: bitmap.width, height: bitmap.height } : null;
};

/** What a picture file contains; a promise for the formats that the browser decodes */
export function readPicture(emu: Emulator, file: Uint8Array): Content | null | Promise<Content | null> {
  if (file.length < PLACEABLE_HEADER_SIZE) return null;
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength), magic = view.getUint16(0, true);
  if (magic === BITMAP_MAGIC) return readBitmap(emu, file);
  if (view.getUint32(0, true) === PLACEABLE_KEY) return readMetafile(emu, file, view);
  if (magic === 0 && (view.getUint16(2, true) === RES_ICON || view.getUint16(2, true) === RES_CURSOR)) return readIcon(emu, file, view);
  if (magic !== GIF_MAGIC && magic !== JPEG_MAGIC) return null;
  return createImageBitmap(new Blob([file as BlobPart])).then(image => {
    const { width, height } = image, canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    return { type: PICTYPE.BITMAP, handle: emu.handles.alloc('bitmap', { width, height, canvas, ctx }), width, height };
  }, () => null);
}
