import type { Emulator } from '../../../emulator';

// Windows metafiles: a header followed by records of a size, a function and its arguments, last one first

export const HEADER_SIZE = 18, HEADER_WORDS = 9;
/** Offsets in the header */
export const VERSION_AT = 4, SIZE_AT = 6, OBJECTS_AT = 10, MAX_RECORD_AT = 12;
export const MEMORY_METAFILE = 1, DISK_METAFILE = 2;
export const VERSION_3 = 0x0300;
/** Size and function of a record */
export const RECORD_HEADER_SIZE = 6;
/** Precedes the header in files made for exchange between programs */
export const PLACEABLE_KEY = 0x9AC6CDD7, PLACEABLE_HEADER_SIZE = 22;

export const META_EOF = 0;
export const META_SETBKCOLOR = 0x0201, META_SETBKMODE = 0x0102, META_SETMAPMODE = 0x0103, META_SETROP2 = 0x0104;
export const META_SETPOLYFILLMODE = 0x0106, META_SETSTRETCHBLTMODE = 0x0107, META_SETTEXTCHAREXTRA = 0x0108;
export const META_SETTEXTCOLOR = 0x0209, META_SETTEXTJUSTIFICATION = 0x020A;
export const META_SETWINDOWORG = 0x020B, META_SETWINDOWEXT = 0x020C, META_SETVIEWPORTORG = 0x020D, META_SETVIEWPORTEXT = 0x020E;
export const META_OFFSETWINDOWORG = 0x020F, META_SCALEWINDOWEXT = 0x0410, META_OFFSETVIEWPORTORG = 0x0211, META_SCALEVIEWPORTEXT = 0x0412;
export const META_LINETO = 0x0213, META_MOVETO = 0x0214, META_EXCLUDECLIPRECT = 0x0415, META_INTERSECTCLIPRECT = 0x0416;
export const META_ARC = 0x0817, META_ELLIPSE = 0x0418, META_FLOODFILL = 0x0419, META_PIE = 0x081A, META_RECTANGLE = 0x041B;
export const META_ROUNDRECT = 0x061C, META_PATBLT = 0x061D, META_SAVEDC = 0x001E, META_SETPIXEL = 0x041F, META_OFFSETCLIPRGN = 0x0220;
export const META_TEXTOUT = 0x0521, META_BITBLT = 0x0922, META_STRETCHBLT = 0x0B23, META_POLYGON = 0x0324, META_POLYLINE = 0x0325;
export const META_ESCAPE = 0x0626, META_RESTOREDC = 0x0127, META_FILLREGION = 0x0228, META_FRAMEREGION = 0x0429;
export const META_INVERTREGION = 0x012A, META_PAINTREGION = 0x012B, META_SELECTCLIPREGION = 0x012C, META_SELECTOBJECT = 0x012D;
export const META_SETTEXTALIGN = 0x012E, META_CHORD = 0x0830, META_SETMAPPERFLAGS = 0x0231, META_EXTTEXTOUT = 0x0A32;
export const META_SETDIBTODEV = 0x0D33, META_SELECTPALETTE = 0x0234, META_REALIZEPALETTE = 0x0035, META_SETPALENTRIES = 0x0037;
export const META_POLYPOLYGON = 0x0538, META_DIBBITBLT = 0x0940, META_DIBSTRETCHBLT = 0x0B41, META_DIBCREATEPATTERNBRUSH = 0x0142;
export const META_STRETCHDIB = 0x0F43, META_EXTFLOODFILL = 0x0548, META_DELETEOBJECT = 0x01F0, META_CREATEPALETTE = 0x00F7;
export const META_CREATEPATTERNBRUSH = 0x01F9, META_CREATEPENINDIRECT = 0x02FA, META_CREATEFONTINDIRECT = 0x02FB;
export const META_CREATEBRUSHINDIRECT = 0x02FC, META_CREATEREGION = 0x06FF;

export const ETO_OPAQUE = 2, ETO_CLIPPED = 4, ETO_GLYPH_INDEX = 0x10;
export const BS_SOLID = 0, BS_PATTERN = 3;
export const REGION_OBJECT = 6;
/** Sizes of the structures of 32-bit programs, and where their parts are */
export const SIZEOF_LOGFONTA = 60, LOGFONT_BYTES_AT = 20, LOGFONT_NAME_AT = 28, FACE_NAME_SIZE = 32;
export const SIZEOF_BITMAPINFOHEADER = 40;
const BITMAPCOREHEADER_SIZE = 12, BI_BITFIELDS = 3, DIB_PAL_COLORS = 1;

/** A metafile in memory; the block belongs to the heap of the program */
export interface Metafile { addr: number; size: number }

/** Size of a DIB's header with its colour table */
export function dibHeaderSize(emu: Emulator, info: number, usage: number): number {
  const { memory } = emu, header = memory.readU32(info), entry = usage === DIB_PAL_COLORS ? 2 : 0;
  if (header === BITMAPCOREHEADER_SIZE) {
    const depth = memory.readU16(info + 10);
    return header + (depth <= 8 ? (1 << depth) * (entry || 3) : 0);
  }
  const depth = memory.readU16(info + 14), used = memory.readU32(info + 32);
  const masks = header === SIZEOF_BITMAPINFOHEADER && memory.readU32(info + 16) === BI_BITFIELDS ? 12 : 0;
  return header + masks + (used || (depth <= 8 ? 1 << depth : 0)) * (entry || 4);
}

/** Size of the pixels of a DIB */
export function dibImageSize(emu: Emulator, info: number): number {
  const { memory } = emu;
  if (memory.readU32(info) === BITMAPCOREHEADER_SIZE) {
    return ((memory.readU16(info + 4) * memory.readU16(info + 10) + 31) >> 5) * 4 * memory.readU16(info + 6);
  }
  const compression = memory.readU32(info + 16), size = memory.readU32(info + 20);
  if (compression && compression !== BI_BITFIELDS) return size;
  return ((memory.readU32(info + 4) * memory.readU16(info + 14) + 31) >> 5) * 4 * Math.abs(memory.readU32(info + 8) | 0);
}

export function freeBlock(emu: Emulator, addr: number): void { emu.heapAllocSizes.delete(addr); }

const scratch = new WeakMap<Emulator, { addr: number; size: number; used: number }>();
const SCRATCH_SIZE = 0x4000;

/** Runs `use` with a piece of the program's memory for arguments that are passed by address */
export function withScratch<T>(emu: Emulator, size: number, use: (addr: number) => T): T {
  let area = scratch.get(emu);
  const wanted = (size + 7) & ~7;
  if (!area || area.used + wanted > area.size) {
    const room = Math.max(wanted, SCRATCH_SIZE);
    scratch.set(emu, area = { addr: emu.allocHeap(room), size: room, used: 0 }); // calls further out still use theirs
  }
  const addr = area.addr + area.used;
  area.used += wanted;
  try { return use(addr); } finally { area.used -= wanted; }
}

/** Size of the header and colours of a DIB that is at hand as bytes */
export function dibHeaderSizeOf(dib: Uint8Array): number {
  const view = new DataView(dib.buffer, dib.byteOffset, dib.length), header = view.getUint32(0, true);
  if (header === BITMAPCOREHEADER_SIZE) return header + (view.getUint16(10, true) <= 8 ? (1 << view.getUint16(10, true)) * 3 : 0);
  const depth = view.getUint16(14, true), masks = header === SIZEOF_BITMAPINFOHEADER && view.getUint32(16, true) === BI_BITFIELDS ? 12 : 0;
  return header + masks + (view.getUint32(32, true) || (depth <= 8 ? 1 << depth : 0)) * 4;
}
