import type { Emulator } from '../../../emulator';
import {
  BS_PATTERN, dibHeaderSize, ETO_CLIPPED, ETO_OPAQUE, FACE_NAME_SIZE, HEADER_SIZE, LOGFONT_BYTES_AT, LOGFONT_NAME_AT,
  META_ARC, META_BITBLT, META_CHORD, META_CREATEBRUSHINDIRECT, META_CREATEFONTINDIRECT, META_CREATEPALETTE, META_CREATEPATTERNBRUSH,
  META_CREATEPENINDIRECT, META_CREATEREGION, META_DELETEOBJECT, META_DIBBITBLT, META_DIBCREATEPATTERNBRUSH, META_DIBSTRETCHBLT,
  META_ELLIPSE, META_EOF, META_EXCLUDECLIPRECT, META_EXTFLOODFILL, META_EXTTEXTOUT, META_FILLREGION, META_FLOODFILL, META_FRAMEREGION,
  META_INTERSECTCLIPRECT, META_INVERTREGION, META_LINETO, META_MOVETO, META_OFFSETCLIPRGN, META_OFFSETVIEWPORTORG, META_OFFSETWINDOWORG,
  META_PAINTREGION, META_PATBLT, META_PIE, META_POLYGON, META_POLYLINE, META_POLYPOLYGON, META_REALIZEPALETTE, META_RECTANGLE,
  META_RESTOREDC, META_ROUNDRECT, META_SAVEDC, META_SCALEVIEWPORTEXT, META_SCALEWINDOWEXT, META_SELECTCLIPREGION, META_SELECTOBJECT,
  META_SELECTPALETTE, META_SETBKCOLOR, META_SETBKMODE, META_SETDIBTODEV, META_SETMAPMODE, META_SETMAPPERFLAGS, META_SETPALENTRIES,
  META_SETPIXEL, META_SETPOLYFILLMODE, META_SETROP2, META_SETSTRETCHBLTMODE, META_SETTEXTALIGN, META_SETTEXTCHAREXTRA, META_SETTEXTCOLOR,
  META_SETTEXTJUSTIFICATION, META_SETVIEWPORTEXT, META_SETVIEWPORTORG, META_SETWINDOWEXT, META_SETWINDOWORG, META_STRETCHBLT,
  META_STRETCHDIB, META_TEXTOUT, OBJECTS_AT, RECORD_HEADER_SIZE, SIZEOF_BITMAPINFOHEADER, SIZEOF_LOGFONTA, withScratch,
  type Metafile,
} from './format';

const OBJ_PEN = 1, OBJ_BRUSH = 2, OBJ_PAL = 5, OBJ_FONT = 6;
const CBM_INIT = 4, DIB_RGB_COLORS = 0;

/** Records whose arguments are 16-bit numbers in the order last to first, and end with an address that is not used */
const POINT_CALLS: Record<number, string> = {
  [META_SETWINDOWORG]: 'SetWindowOrgEx', [META_SETWINDOWEXT]: 'SetWindowExtEx', [META_SETVIEWPORTORG]: 'SetViewportOrgEx',
  [META_SETVIEWPORTEXT]: 'SetViewportExtEx', [META_OFFSETWINDOWORG]: 'OffsetWindowOrgEx', [META_OFFSETVIEWPORTORG]: 'OffsetViewportOrgEx',
  [META_SCALEWINDOWEXT]: 'ScaleWindowExtEx', [META_SCALEVIEWPORTEXT]: 'ScaleViewportExtEx', [META_MOVETO]: 'MoveToEx',
  [META_LINETO]: 'LineTo', [META_EXCLUDECLIPRECT]: 'ExcludeClipRect', [META_INTERSECTCLIPRECT]: 'IntersectClipRect',
  [META_ARC]: 'Arc', [META_PIE]: 'Pie', [META_CHORD]: 'Chord', [META_ELLIPSE]: 'Ellipse', [META_RECTANGLE]: 'Rectangle',
  [META_ROUNDRECT]: 'RoundRect', [META_OFFSETCLIPRGN]: 'OffsetClipRgn', [META_SETTEXTJUSTIFICATION]: 'SetTextJustification',
};
/** Records with one 16-bit argument */
const MODE_CALLS: Record<number, string> = {
  [META_SETBKMODE]: 'SetBkMode', [META_SETMAPMODE]: 'SetMapMode', [META_SETROP2]: 'SetROP2', [META_SETPOLYFILLMODE]: 'SetPolyFillMode',
  [META_SETSTRETCHBLTMODE]: 'SetStretchBltMode', [META_SETTEXTCHAREXTRA]: 'SetTextCharacterExtra', [META_SETTEXTALIGN]: 'SetTextAlign',
  [META_RESTOREDC]: 'RestoreDC',
};

/** PlayMetaFileRecord: `table` holds the handles of the objects made so far */
export function playRecord(emu: Emulator, hdc: number, table: number, record: number, objects: number): boolean {
  const { memory } = emu, gdi = (name: string, ...args: number[]) => emu.callApi(`GDI32.DLL:${name}`, ...args);
  const words = memory.readU32(record), code = memory.readU16(record + 4), args = record + RECORD_HEADER_SIZE, count = Math.max(0, words - 3);
  const word = (i: number) => (i < count ? memory.readU16(args + i * 2) : 0), number = (i: number) => (word(i) << 16) >> 16;
  const long = (i: number) => (word(i) | (word(i + 1) << 16)) >>> 0;
  const object = (i: number) => (word(i) < objects ? memory.readU32(table + word(i) * 4) : 0);
  const add = (handle: number): boolean => {
    for (let i = 0; i < objects; i++) if (!memory.readU32(table + i * 4)) { memory.writeU32(table + i * 4, handle); return handle !== 0; }
    return false;
  };
  /** Points of a polygon, as 32-bit programs pass them */
  const withPoints = (at: number, points: number, use: (addr: number) => number) => withScratch(emu, points * 8, addr => {
    for (let i = 0; i < points * 2; i++) memory.writeU32(addr + i * 4, number(at + i) >>> 0);
    return use(addr);
  });
  const withBitmap = (bitmap: number, use: (dc: number) => number) => {
    const dc = gdi('CreateCompatibleDC', hdc), old = gdi('SelectObject', dc, bitmap);
    const result = use(dc);
    gdi('SelectObject', dc, old);
    gdi('DeleteDC', dc);
    gdi('DeleteObject', bitmap);
    return result;
  };
  /** The bitmap that stands in the record itself, in the form of Windows 2 */
  const oldBitmap = (i: number) => withScratch(emu, word(i + 3) * word(i + 2), bits => {
    memory.copyFrom(bits, memory.slice(args + (i + 5) * 2, word(i + 3) * word(i + 2)));
    return gdi('CreateBitmap', word(i + 1), word(i + 2), word(i + 4) & 0xFF, word(i + 4) >> 8, bits);
  });

  if (POINT_CALLS[code]) {
    const inOrder = Array.from({ length: code >> 8 }, (_, i) => number(i) >>> 0).reverse();
    return gdi(POINT_CALLS[code], hdc, ...inOrder, 0) !== 0;
  }
  if (MODE_CALLS[code]) return gdi(MODE_CALLS[code], hdc, number(0) >>> 0) !== 0;
  switch (code) {
    case META_EOF: return true;
    case META_SAVEDC: return gdi('SaveDC', hdc) !== 0;
    case META_SETBKCOLOR: gdi('SetBkColor', hdc, long(0)); return true;
    case META_SETTEXTCOLOR: gdi('SetTextColor', hdc, long(0)); return true;
    case META_SETMAPPERFLAGS: gdi('SetMapperFlags', hdc, long(0)); return true;
    case META_SETPIXEL: gdi('SetPixel', hdc, number(3), number(2), long(0)); return true;
    case META_FLOODFILL: return gdi('FloodFill', hdc, number(3), number(2), long(0)) !== 0;
    case META_EXTFLOODFILL: return gdi('ExtFloodFill', hdc, number(4), number(3), long(1), word(0)) !== 0;
    case META_PATBLT: return gdi('PatBlt', hdc, number(5), number(4), number(3), number(2), long(0)) !== 0;
    case META_POLYGON: return withPoints(1, word(0), points => gdi('Polygon', hdc, points, word(0))) !== 0;
    case META_POLYLINE: return withPoints(1, word(0), points => gdi('Polyline', hdc, points, word(0))) !== 0;
    case META_POLYPOLYGON: {
      const polygons = word(0), sizes = Array.from({ length: polygons }, (_, i) => word(1 + i));
      return withScratch(emu, polygons * 4, counts => {
        sizes.forEach((size, i) => memory.writeU32(counts + i * 4, size));
        return withPoints(1 + polygons, sizes.reduce((sum, size) => sum + size, 0), points => gdi('PolyPolygon', hdc, points, counts, polygons));
      }) !== 0;
    }
    case META_TEXTOUT: {
      const length = word(0), after = 1 + ((length + 1) >> 1);
      return gdi('TextOutA', hdc, number(after + 1), number(after), args + 2, length) !== 0;
    }
    case META_EXTTEXTOUT: {
      const length = word(2), options = word(3), box = options & (ETO_OPAQUE | ETO_CLIPPED) ? 4 : 0;
      const text = 4 + box, widths = text + ((length + 1) >> 1), spaced = length > 0 && count >= widths + length;
      return withScratch(emu, 16 + length * 4, addr => {
        for (let i = 0; i < 4; i++) memory.writeU32(addr + i * 4, box ? number(4 + i) >>> 0 : 0);
        for (let i = 0; i < length; i++) memory.writeU32(addr + 16 + i * 4, spaced ? number(widths + i) >>> 0 : 0);
        return gdi('ExtTextOutA', hdc, number(1), number(0), options, box ? addr : 0, args + text * 2, length, spaced ? addr + 16 : 0);
      }) !== 0;
    }

    case META_SELECTOBJECT: return gdi('SelectObject', hdc, object(0)) !== 0;
    case META_SELECTCLIPREGION: gdi('SelectClipRgn', hdc, word(0) ? object(0) : 0); return true;
    case META_SELECTPALETTE: gdi('SelectPalette', hdc, object(count > 1 ? 1 : 0), 0); return true;
    case META_REALIZEPALETTE: gdi('RealizePalette', hdc); return true;
    case META_SETPALENTRIES: gdi('SetPaletteEntries', gdi('GetCurrentObject', hdc, OBJ_PAL), word(0), word(1), args + 4); return true;
    case META_FILLREGION: return gdi('FillRgn', hdc, object(1), object(0)) !== 0;
    case META_FRAMEREGION: return gdi('FrameRgn', hdc, object(3), object(2), number(1), number(0)) !== 0;
    case META_INVERTREGION: return gdi('InvertRgn', hdc, object(0)) !== 0;
    case META_PAINTREGION: return gdi('PaintRgn', hdc, object(0)) !== 0;
    case META_DELETEOBJECT:
      if (word(0) >= objects) return false;
      gdi('DeleteObject', object(0));
      memory.writeU32(table + word(0) * 4, 0);
      return true;

    case META_CREATEPENINDIRECT: return add(gdi('CreatePen', word(0), number(1), long(3)));
    case META_CREATEBRUSHINDIRECT: return add(withScratch(emu, 12, brush => {
      [word(0), long(1), word(3)].forEach((value, i) => memory.writeU32(brush + i * 4, value));
      return gdi('CreateBrushIndirect', brush);
    }));
    case META_CREATEFONTINDIRECT: return add(withScratch(emu, SIZEOF_LOGFONTA, font => {
      memory.copyFrom(font, new Uint8Array(SIZEOF_LOGFONTA));
      for (let i = 0; i < 5; i++) memory.writeU32(font + i * 4, number(i) >>> 0);
      memory.copyFrom(font + LOGFONT_BYTES_AT, memory.slice(args + 10, LOGFONT_NAME_AT - LOGFONT_BYTES_AT));
      memory.copyFrom(font + LOGFONT_NAME_AT, memory.slice(args + 18, Math.min(FACE_NAME_SIZE - 1, Math.max(0, count * 2 - 18))));
      return gdi('CreateFontIndirectA', font);
    }));
    case META_CREATEPALETTE: return add(gdi('CreatePalette', args));
    case META_CREATEPATTERNBRUSH: {
      const bitmap = oldBitmap(0), brush = gdi('CreatePatternBrush', bitmap);
      return add(brush);
    }
    case META_DIBCREATEPATTERNBRUSH: {
      const dib = args + 4;
      if (word(0) !== BS_PATTERN) return add(gdi('CreateDIBPatternBrushPt', dib, word(1)));
      const bitmap = gdi('CreateDIBitmap', hdc, dib, CBM_INIT, dib + dibHeaderSize(emu, dib, word(1)), dib, word(1));
      return add(gdi('CreatePatternBrush', bitmap));
    }
    case META_CREATEREGION: {
      const all = gdi('CreateRectRgn', 0, 0, 0, 0), RGN_OR = 2;
      for (let at = 11, scan = 0; scan < word(5) && at < count; scan++) {
        const edges = word(at), top = number(at + 1), bottom = number(at + 2);
        for (let i = 0; i + 1 < edges; i += 2) {
          const part = gdi('CreateRectRgn', number(at + 3 + i), top, number(at + 4 + i), bottom);
          gdi('CombineRgn', all, all, part, RGN_OR);
          gdi('DeleteObject', part);
        }
        at += 4 + edges;
      }
      return add(all);
    }

    case META_STRETCHDIB: {
      const info = args + 22;
      return gdi('StretchDIBits', hdc, number(10), number(9), number(8), number(7), number(6), number(5), number(4), number(3),
        info + dibHeaderSize(emu, info, word(2)), info, word(2), long(0)) !== 0;
    }
    case META_SETDIBTODEV: {
      const info = args + 18;
      return gdi('SetDIBitsToDevice', hdc, number(8), number(7), number(6), number(5), number(4), number(3), word(2), word(1),
        info + dibHeaderSize(emu, info, word(0)), info, word(0)) !== 0;
    }
    case META_DIBSTRETCHBLT: {
      if (words === (code >> 8) + 3) return gdi('PatBlt', hdc, number(10), number(9), number(8), number(7), long(0)) !== 0; // no source
      const info = args + 20;
      return gdi('StretchDIBits', hdc, number(9), number(8), number(7), number(6), number(5), sourceTop(info, number(4), number(2)), number(3), number(2),
        info + dibHeaderSize(emu, info, DIB_RGB_COLORS), info, DIB_RGB_COLORS, long(0)) !== 0;
    }
    case META_DIBBITBLT: {
      if (words === (code >> 8) + 3) return gdi('PatBlt', hdc, number(8), number(7), number(6), number(5), long(0)) !== 0;
      const info = args + 16, width = number(5), height = number(4);
      return gdi('StretchDIBits', hdc, number(7), number(6), width, height, number(3), sourceTop(info, number(2), height), width, height,
        info + dibHeaderSize(emu, info, DIB_RGB_COLORS), info, DIB_RGB_COLORS, long(0)) !== 0;
    }
    case META_BITBLT:
      return withBitmap(oldBitmap(8), source => gdi('BitBlt', hdc, number(7), number(6), number(5), number(4), source, number(3), number(2), long(0))) !== 0;
    case META_STRETCHBLT:
      return withBitmap(oldBitmap(10), source => gdi('StretchBlt', hdc, number(9), number(8), number(7), number(6), source, number(5), number(4), number(3), number(2), long(0))) !== 0;
    default: return true; // escapes of printer drivers
  }

  /** StretchDIBits counts lines from the bottom of the picture, the blits from its top */
  function sourceTop(info: number, top: number, height: number): number {
    const total = memory.readU32(info) >= SIZEOF_BITMAPINFOHEADER ? memory.readU32(info + 8) | 0 : memory.readU16(info + 6);
    return total < 0 ? top : total - top - height;
  }
}

/** Addresses of the records of a metafile */
export function recordsOf(emu: Emulator, { addr, size }: Metafile): number[] {
  const records: number[] = [];
  for (let at = addr + HEADER_SIZE; at + RECORD_HEADER_SIZE <= addr + size;) {
    const words = emu.memory.readU32(at);
    if (words < 3 || emu.memory.readU16(at + 4) === META_EOF) break;
    records.push(at);
    at += words * 2;
  }
  return records;
}

/** The objects that are selected now; the returned function selects them again and deletes those of the metafile */
export function keepObjects(emu: Emulator, hdc: number, table: number, objects: number): () => void {
  const gdi = (name: string, ...args: number[]) => emu.callApi(`GDI32.DLL:${name}`, ...args);
  const selected = [OBJ_PEN, OBJ_BRUSH, OBJ_FONT].map(type => gdi('GetCurrentObject', hdc, type));
  return () => {
    for (const handle of selected) if (handle) gdi('SelectObject', hdc, handle);
    for (let i = 0; i < objects; i++) {
      const handle = emu.memory.readU32(table + i * 4);
      if (handle) gdi('DeleteObject', handle);
    }
  };
}

export function playMetafile(emu: Emulator, hdc: number, file: Metafile): void {
  const objects = emu.memory.readU16(file.addr + OBJECTS_AT);
  withScratch(emu, objects * 4, table => {
    emu.memory.copyFrom(table, new Uint8Array(objects * 4));
    const restore = keepObjects(emu, hdc, table, objects);
    for (const record of recordsOf(emu, file)) playRecord(emu, hdc, table, record, objects);
    restore();
  });
}
