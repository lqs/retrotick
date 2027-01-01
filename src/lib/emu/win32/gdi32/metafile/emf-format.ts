// Enhanced metafiles: numbers of the records, places in them, and a writer

export const EMR_HEADER = 1, EMR_POLYBEZIER = 2, EMR_POLYGON = 3, EMR_POLYLINE = 4, EMR_POLYBEZIERTO = 5, EMR_POLYLINETO = 6;
export const EMR_POLYPOLYLINE = 7, EMR_POLYPOLYGON = 8, EMR_SETWINDOWEXTEX = 9, EMR_SETWINDOWORGEX = 10, EMR_SETVIEWPORTEXTEX = 11;
export const EMR_SETVIEWPORTORGEX = 12, EMR_SETBRUSHORGEX = 13, EMR_EOF = 14, EMR_SETPIXELV = 15, EMR_SETMAPPERFLAGS = 16;
export const EMR_SETMAPMODE = 17, EMR_SETBKMODE = 18, EMR_SETPOLYFILLMODE = 19, EMR_SETROP2 = 20, EMR_SETSTRETCHBLTMODE = 21;
export const EMR_SETTEXTALIGN = 22, EMR_SETCOLORADJUSTMENT = 23, EMR_SETTEXTCOLOR = 24, EMR_SETBKCOLOR = 25, EMR_OFFSETCLIPRGN = 26;
export const EMR_MOVETOEX = 27, EMR_EXCLUDECLIPRECT = 29, EMR_INTERSECTCLIPRECT = 30, EMR_SCALEVIEWPORTEXTEX = 31;
export const EMR_SCALEWINDOWEXTEX = 32, EMR_SAVEDC = 33, EMR_RESTOREDC = 34, EMR_SETWORLDTRANSFORM = 35, EMR_MODIFYWORLDTRANSFORM = 36;
export const EMR_SELECTOBJECT = 37, EMR_CREATEPEN = 38, EMR_CREATEBRUSHINDIRECT = 39, EMR_DELETEOBJECT = 40, EMR_ANGLEARC = 41;
export const EMR_ELLIPSE = 42, EMR_RECTANGLE = 43, EMR_ROUNDRECT = 44, EMR_ARC = 45, EMR_CHORD = 46, EMR_PIE = 47, EMR_SELECTPALETTE = 48;
export const EMR_CREATEPALETTE = 49, EMR_SETPALETTEENTRIES = 50, EMR_RESIZEPALETTE = 51, EMR_REALIZEPALETTE = 52, EMR_EXTFLOODFILL = 53;
export const EMR_LINETO = 54, EMR_ARCTO = 55, EMR_POLYDRAW = 56, EMR_SETARCDIRECTION = 57, EMR_SETMITERLIMIT = 58, EMR_BEGINPATH = 59;
export const EMR_ENDPATH = 60, EMR_CLOSEFIGURE = 61, EMR_FILLPATH = 62, EMR_STROKEANDFILLPATH = 63, EMR_STROKEPATH = 64;
export const EMR_FLATTENPATH = 65, EMR_WIDENPATH = 66, EMR_SELECTCLIPPATH = 67, EMR_ABORTPATH = 68, EMR_GDICOMMENT = 70, EMR_FILLRGN = 71;
export const EMR_FRAMERGN = 72, EMR_INVERTRGN = 73, EMR_PAINTRGN = 74, EMR_EXTSELECTCLIPRGN = 75, EMR_BITBLT = 76, EMR_STRETCHBLT = 77;
export const EMR_MASKBLT = 78, EMR_PLGBLT = 79, EMR_SETDIBITSTODEVICE = 80, EMR_STRETCHDIBITS = 81, EMR_EXTCREATEFONTINDIRECTW = 82;
export const EMR_EXTTEXTOUTA = 83, EMR_EXTTEXTOUTW = 84, EMR_POLYBEZIER16 = 85, EMR_POLYGON16 = 86, EMR_POLYLINE16 = 87;
export const EMR_POLYBEZIERTO16 = 88, EMR_POLYLINETO16 = 89, EMR_POLYPOLYLINE16 = 90, EMR_POLYPOLYGON16 = 91, EMR_POLYDRAW16 = 92;
export const EMR_CREATEMONOBRUSH = 93, EMR_CREATEDIBPATTERNBRUSHPT = 94, EMR_EXTCREATEPEN = 95, EMR_POLYTEXTOUTA = 96, EMR_POLYTEXTOUTW = 97;

export const RECORD_HEADER = 8;
/** ENHMETAHEADER, in its first and its present form */
export const EMF_HEADER_MIN = 88, EMF_HEADER_SIZE = 108, EMF_SIGNATURE = 0x464D4520, EMF_VERSION = 0x10000;
export const AT_BOUNDS = 8, AT_FRAME = 24, AT_SIGNATURE = 40, AT_VERSION = 44, AT_BYTES = 48, AT_RECORDS = 52, AT_HANDLES = 56;
export const AT_DESCRIPTION_LENGTH = 60, AT_DESCRIPTION = 64, AT_PALETTE = 68, AT_DEVICE = 72, AT_MILLIMETERS = 80, AT_MICROMETERS = 100;
/** Stock objects are numbered as the handles of Windows are, with this bit */
export const STOCK_OBJECT = 0x80000000;
/** Hundredths of a millimetre, in which the frame is given */
export const PER_MILLIMETER = 100;

/** Numbers of 32 bits and then bytes, filled up to whole numbers */
export function packed(numbers: number[], ...parts: Uint8Array[]): Uint8Array {
  const start = numbers.length * 4, size = parts.reduce((sum, part) => sum + (part.length + 3 & ~3), start);
  const bytes = new Uint8Array(size), view = new DataView(bytes.buffer);
  numbers.forEach((value, i) => view.setUint32(i * 4, value >>> 0, true));
  let at = start;
  for (const part of parts) { bytes.set(part, at); at += part.length + 3 & ~3; }
  return bytes;
}

export const floatBits = (value: number): number => new Uint32Array(Float32Array.of(value).buffer)[0];
export const utf16 = (text: string): Uint8Array => new Uint8Array(Uint16Array.from(text, char => char.charCodeAt(0)).buffer);
