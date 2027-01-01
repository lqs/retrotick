import type { Emulator } from '../../../emulator';
import { encodeMBCS } from '../../../memory';
import type { DCInfo } from '../types';
import { bitmapDib, programDib } from './dib-data';
import {
  ETO_CLIPPED, ETO_GLYPH_INDEX, ETO_OPAQUE,
  META_ARC, META_CHORD, META_DIBBITBLT, META_DIBSTRETCHBLT, META_ELLIPSE, META_EXCLUDECLIPRECT, META_EXTFLOODFILL, META_EXTTEXTOUT,
  META_FILLREGION, META_FLOODFILL, META_FRAMEREGION, META_INTERSECTCLIPRECT, META_INVERTREGION, META_LINETO, META_MOVETO,
  META_OFFSETCLIPRGN, META_OFFSETVIEWPORTORG, META_OFFSETWINDOWORG, META_PAINTREGION, META_PATBLT, META_PIE, META_POLYGON, META_POLYLINE,
  META_POLYPOLYGON, META_REALIZEPALETTE, META_RECTANGLE, META_RESTOREDC, META_ROUNDRECT, META_SAVEDC, META_SCALEVIEWPORTEXT,
  META_SCALEWINDOWEXT, META_SELECTCLIPREGION, META_SELECTOBJECT, META_SELECTPALETTE, META_SETBKCOLOR, META_SETBKMODE, META_SETDIBTODEV,
  META_SETMAPMODE, META_SETMAPPERFLAGS, META_SETPIXEL, META_SETPOLYFILLMODE, META_SETROP2, META_SETSTRETCHBLTMODE, META_SETTEXTALIGN,
  META_SETTEXTCHAREXTRA, META_SETTEXTCOLOR, META_SETTEXTJUSTIFICATION, META_SETVIEWPORTEXT, META_SETVIEWPORTORG, META_SETWINDOWEXT,
  META_SETWINDOWORG, META_STRETCHDIB, META_TEXTOUT,
} from './format';
import type { Recorder } from './recorder';

/** The recorder of a metafile device context */
export type FindRecorder = (hdc: number) => Recorder | undefined;

/** Calls that change the state of the device context: name, record, number of 16-bit arguments that are recorded */
const STATE_CALLS: [string, number, number][] = [
  ['SetBkMode', META_SETBKMODE, 1], ['SetMapMode', META_SETMAPMODE, 1], ['SetROP2', META_SETROP2, 1], ['SetPolyFillMode', META_SETPOLYFILLMODE, 1],
  ['SetStretchBltMode', META_SETSTRETCHBLTMODE, 1], ['SetTextCharacterExtra', META_SETTEXTCHAREXTRA, 1], ['SetTextAlign', META_SETTEXTALIGN, 1],
  ['SetTextJustification', META_SETTEXTJUSTIFICATION, 2], ['SetWindowOrgEx', META_SETWINDOWORG, 2], ['SetWindowExtEx', META_SETWINDOWEXT, 2],
  ['SetViewportOrgEx', META_SETVIEWPORTORG, 2], ['SetViewportExtEx', META_SETVIEWPORTEXT, 2], ['OffsetWindowOrgEx', META_OFFSETWINDOWORG, 2],
  ['OffsetViewportOrgEx', META_OFFSETVIEWPORTORG, 2], ['ScaleWindowExtEx', META_SCALEWINDOWEXT, 4], ['ScaleViewportExtEx', META_SCALEVIEWPORTEXT, 4],
  ['MoveToEx', META_MOVETO, 2], ['SaveDC', META_SAVEDC, 0], ['RestoreDC', META_RESTOREDC, 1], ['RealizePalette', META_REALIZEPALETTE, 0],
];
const DRAW_CALLS: [string, number, number][] = [
  ['LineTo', META_LINETO, 2], ['Rectangle', META_RECTANGLE, 4], ['Ellipse', META_ELLIPSE, 4], ['RoundRect', META_ROUNDRECT, 6], ['Arc', META_ARC, 8],
  ['Pie', META_PIE, 8], ['Chord', META_CHORD, 8], ['ExcludeClipRect', META_EXCLUDECLIPRECT, 4], ['IntersectClipRect', META_INTERSECTCLIPRECT, 4],
  ['OffsetClipRgn', META_OFFSETCLIPRGN, 2],
];
const PATCOPY = 0x00F00021, DSTINVERT = 0x00550009, SRCCOPY = 0x00CC0020;
/** FillRect takes the number of a system colour plus one as a brush */
const SYSTEM_COLORS = 30;
const SIZEOF_RECT = 16, POLYGON_LIMIT = 0x7FFF;

/** Makes the drawing functions record when they are called for a metafile */
export function recordCalls(emu: Emulator, find: FindRecorder, recorders: () => Iterable<Recorder>): void {
  const { memory } = emu;
  const long = (value: number) => [value, value >>> 16];
  const int = (at: number) => memory.readU32(at) | 0;
  /** `record` runs instead of the function; true: the function runs as well, on the bitmap nobody sees */
  const hook = (name: string, record: (to: Recorder, arg: (i: number) => number) => boolean | void, dll = 'GDI32.DLL') => {
    const def = emu.apiDefs.get(`${dll}:${name}`);
    if (!def) return;
    const { handler } = def;
    def.handler = () => {
      const to = find(emu.readArg(0));
      return to && !record(to, i => emu.readArg(i)) ? 1 : handler(emu);
    };
  };
  const lastFirst = (count: number, arg: (i: number) => number) => Array.from({ length: count }, (_, i) => arg(count - i));
  for (const [name, code, count] of STATE_CALLS) hook(name, (to, arg) => { to.add(code, lastFirst(count, arg)); return true; });
  for (const [name, code, count] of DRAW_CALLS) hook(name, (to, arg) => to.add(code, lastFirst(count, arg)));
  hook('SetBkColor', (to, arg) => { to.add(META_SETBKCOLOR, long(arg(1))); return true; });
  hook('SetTextColor', (to, arg) => { to.add(META_SETTEXTCOLOR, long(arg(1))); return true; });
  hook('SetMapperFlags', (to, arg) => to.add(META_SETMAPPERFLAGS, long(arg(1))));
  for (const name of ['SetPixel', 'SetPixelV']) hook(name, (to, arg) => to.add(META_SETPIXEL, [...long(arg(3)), arg(2), arg(1)]));
  hook('FloodFill', (to, arg) => to.add(META_FLOODFILL, [...long(arg(3)), arg(2), arg(1)]));
  hook('ExtFloodFill', (to, arg) => to.add(META_EXTFLOODFILL, [arg(4), ...long(arg(3)), arg(2), arg(1)]));

  // Objects
  const withObject = (name: string, code: number, more: (arg: (i: number) => number) => number[] = () => [], select = false) => hook(name, (to, arg) => {
    const object = to.object(arg(1));
    if (object !== null) to.add(code, [...more(arg), object]);
    return select;
  });
  withObject('SelectObject', META_SELECTOBJECT, undefined, true);
  withObject('SelectPalette', META_SELECTPALETTE, undefined, true);
  withObject('PaintRgn', META_PAINTREGION);
  withObject('InvertRgn', META_INVERTREGION);
  hook('SelectClipRgn', (to, arg) => {
    const object = arg(1) ? to.object(arg(1)) : 0;
    if (object !== null) to.add(META_SELECTCLIPREGION, [object]);
  });
  for (const [name, code] of [['FillRgn', META_FILLREGION], ['FrameRgn', META_FRAMEREGION]] as const) {
    hook(name, (to, arg) => {
      const region = to.object(arg(1)), brush = to.object(arg(2));
      if (region !== null && brush !== null) to.add(code, code === META_FRAMEREGION ? [arg(4), arg(3), brush, region] : [brush, region]);
    });
  }
  const { handler: deleteObject } = emu.apiDefs.get('GDI32.DLL:DeleteObject')!;
  emu.apiDefs.get('GDI32.DLL:DeleteObject')!.handler = () => {
    for (const recorder of recorders()) recorder.deleted(emu.readArg(0));
    return deleteObject(emu);
  };

  // Polygons
  const points = (at: number, count: number) => Array.from({ length: count * 2 }, (_, i) => int(at + i * 4));
  hook('Polygon', (to, arg) => to.add(META_POLYGON, [arg(2), ...points(arg(1), arg(2))]));
  hook('Polyline', (to, arg) => to.add(META_POLYLINE, [arg(2), ...points(arg(1), arg(2))]));
  hook('PolyPolygon', (to, arg) => {
    const sizes = Array.from({ length: Math.min(arg(3), POLYGON_LIMIT) }, (_, i) => int(arg(2) + i * 4));
    to.add(META_POLYPOLYGON, [sizes.length, ...sizes, ...points(arg(1), sizes.reduce((sum, size) => sum + size, 0))]);
  });
  hook('PolyPolyline', (to, arg) => {
    for (let i = 0, at = arg(1); i < arg(3); i++) {
      const size = int(arg(2) + i * 4);
      to.add(META_POLYLINE, [size, ...points(at, size)]);
      at += size * 8;
    }
  });

  // Text
  const text = (at: number, count: number, wide: boolean): Uint8Array => (wide
    ? encodeMBCS(String.fromCharCode(...Array.from({ length: count }, (_, i) => memory.readU16(at + i * 2)))) : memory.slice(at, count));
  const words = (bytes: Uint8Array) => Array.from({ length: (bytes.length + 1) >> 1 }, (_, i) => bytes[i * 2] | ((bytes[i * 2 + 1] ?? 0) << 8));
  for (const wide of [false, true]) {
    hook(wide ? 'TextOutW' : 'TextOutA', (to, arg) => {
      const bytes = text(arg(3), arg(4), wide);
      to.add(META_TEXTOUT, [bytes.length, ...words(bytes), arg(2), arg(1)]);
    });
    hook(wide ? 'ExtTextOutW' : 'ExtTextOutA', (to, arg) => {
      const bytes = text(arg(5), arg(6), wide), box = arg(4), options = box ? arg(3) & ~ETO_GLYPH_INDEX : 0, widths = arg(7);
      const edges = options & (ETO_OPAQUE | ETO_CLIPPED) ? [0, 1, 2, 3].map(i => int(box + i * 4)) : [];
      const spaces = widths && bytes.length === arg(6) ? Array.from(bytes, (_, i) => int(widths + i * 4)) : [];
      to.add(META_EXTTEXTOUT, [arg(2), arg(1), bytes.length, options, ...edges, ...words(bytes), ...spaces]);
    });
  }

  // Rectangles that USER32 fills with a brush
  const fill = (to: Recorder, brush: number, rop: number, [left, top, right, bottom]: number[]) => {
    const object = brush ? to.object(brush) : null, before = emu.getDC(emu.readArg(0))?.selectedBrush ?? 0;
    if (object !== null) to.add(META_SELECTOBJECT, [object]);
    to.add(META_PATBLT, [...long(rop), bottom - top, right - left, top, left]);
    const old = object !== null && before ? to.object(before) : null;
    if (old !== null) to.add(META_SELECTOBJECT, [old]);
  };
  const box = (at: number) => Array.from({ length: SIZEOF_RECT / 4 }, (_, i) => int(at + i * 4));
  hook('PatBlt', (to, arg) => to.add(META_PATBLT, [...long(arg(5)), arg(4), arg(3), arg(2), arg(1)]));
  hook('FillRect', (to, arg) => {
    const color = arg(2) <= SYSTEM_COLORS ? emu.callApi('USER32.DLL:GetSysColorBrush', arg(2) - 1) : arg(2);
    fill(to, color, PATCOPY, box(arg(1)));
  }, 'USER32.DLL');
  hook('InvertRect', (to, arg) => fill(to, 0, DSTINVERT, box(arg(1))), 'USER32.DLL');
  hook('FrameRect', (to, arg) => {
    const [left, top, right, bottom] = box(arg(1));
    for (const edge of [[left, top, right, top + 1], [left, bottom - 1, right, bottom], [left, top, left + 1, bottom], [right - 1, top, right, bottom]]) {
      fill(to, arg(2), PATCOPY, edge);
    }
  }, 'USER32.DLL');

  // Pictures
  const picture = (hdc: number) => {
    const bitmap = emu.handles.get<DCInfo>(hdc)?.selectedBitmap;
    return bitmap ? bitmapDib(emu, bitmap) : null;
  };
  hook('BitBlt', (to, arg) => {
    const dib = picture(arg(5));
    if (dib) to.add(META_DIBBITBLT, [...long(arg(8)), arg(7), arg(6), arg(4), arg(3), arg(2), arg(1)], dib);
    else to.add(META_DIBBITBLT, [...long(arg(8)), arg(7), arg(6), 0, arg(4), arg(3), arg(2), arg(1)]);
  });
  hook('StretchBlt', (to, arg) => {
    const dib = picture(arg(5));
    if (dib) to.add(META_DIBSTRETCHBLT, [...long(arg(10)), arg(9), arg(8), arg(7), arg(6), arg(4), arg(3), arg(2), arg(1)], dib);
  });
  hook('StretchDIBits', (to, arg) => {
    const [x, y, width, height, sourceX, sourceY, sourceWidth, sourceHeight, bits, info, usage, rop] = Array.from({ length: 12 }, (_, i) => arg(i + 1));
    to.add(META_STRETCHDIB, [...long(rop || SRCCOPY), usage, sourceHeight, sourceWidth, sourceY, sourceX, height, width, y, x], programDib(emu, info, bits, usage));
  });
  hook('SetDIBitsToDevice', (to, arg) => {
    const [x, y, width, height, sourceX, sourceY, first, lines, bits, info, usage] = Array.from({ length: 11 }, (_, i) => arg(i + 1));
    to.add(META_SETDIBTODEV, [usage, lines, first, sourceY, sourceX, height, width, y, x], programDib(emu, info, bits, usage));
  });
}
