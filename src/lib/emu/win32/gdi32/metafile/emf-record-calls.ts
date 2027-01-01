import type { Emulator } from '../../../emulator';
import { PS_GEOMETRIC } from '../../types';
import { cellHeight } from '../text-out';
import { readTextA } from '../_helpers';
import { logicalToDevice } from '../map-mode';
import type { Point } from '../path-shape';
import { scaleOf } from '../scaling';
import type { DCInfo } from '../types';
import { bitmapDib, programDib } from './dib-data';
import {
  EMR_ABORTPATH, EMR_ANGLEARC, EMR_ARC, EMR_ARCTO, EMR_BEGINPATH, EMR_BITBLT, EMR_CHORD, EMR_CLOSEFIGURE, EMR_ELLIPSE, EMR_ENDPATH, EMR_EXCLUDECLIPRECT,
  EMR_EXTFLOODFILL, EMR_EXTSELECTCLIPRGN, EMR_EXTTEXTOUTW, EMR_FILLPATH, EMR_FILLRGN, EMR_FLATTENPATH, EMR_FRAMERGN, EMR_GDICOMMENT, EMR_INTERSECTCLIPRECT,
  EMR_INVERTRGN, EMR_LINETO, EMR_MASKBLT, EMR_MOVETOEX, EMR_OFFSETCLIPRGN, EMR_PAINTRGN, EMR_PIE, EMR_PLGBLT, EMR_POLYBEZIER, EMR_POLYBEZIERTO,
  EMR_POLYDRAW, EMR_POLYGON, EMR_POLYLINE, EMR_POLYLINETO, EMR_POLYPOLYGON, EMR_POLYPOLYLINE, EMR_REALIZEPALETTE, EMR_RECTANGLE, EMR_RESIZEPALETTE, EMR_RESTOREDC,
  EMR_ROUNDRECT, EMR_SAVEDC, EMR_SCALEVIEWPORTEXTEX, EMR_SCALEWINDOWEXTEX, EMR_SELECTCLIPPATH, EMR_SELECTOBJECT, EMR_SELECTPALETTE, EMR_SETARCDIRECTION,
  EMR_SETBKCOLOR, EMR_SETBKMODE, EMR_SETBRUSHORGEX, EMR_SETDIBITSTODEVICE, EMR_SETMAPMODE, EMR_SETMAPPERFLAGS, EMR_SETMITERLIMIT, EMR_SETPALETTEENTRIES,
  EMR_SETPIXELV, EMR_SETPOLYFILLMODE, EMR_SETROP2, EMR_SETSTRETCHBLTMODE, EMR_SETTEXTALIGN, EMR_SETTEXTCOLOR, EMR_SETVIEWPORTEXTEX, EMR_SETVIEWPORTORGEX,
  EMR_SETWINDOWEXTEX, EMR_SETWINDOWORGEX, EMR_STRETCHBLT, EMR_STRETCHDIBITS, EMR_STROKEANDFILLPATH, EMR_STROKEPATH, EMR_WIDENPATH, floatBits, PER_MILLIMETER, utf16,
} from './emf-format';
import type { EnhancedRecorder } from './emf-recorder';
import { dibHeaderSizeOf, withScratch } from './format';

/** Calls that change the state of the device context: record, number of arguments that are recorded */
const STATE_CALLS: Record<string, [number, number]> = {
  SetWindowExtEx: [EMR_SETWINDOWEXTEX, 2], SetWindowOrgEx: [EMR_SETWINDOWORGEX, 2], SetViewportExtEx: [EMR_SETVIEWPORTEXTEX, 2],
  SetViewportOrgEx: [EMR_SETVIEWPORTORGEX, 2], ScaleViewportExtEx: [EMR_SCALEVIEWPORTEXTEX, 4], ScaleWindowExtEx: [EMR_SCALEWINDOWEXTEX, 4],
  SetBrushOrgEx: [EMR_SETBRUSHORGEX, 2], SetMapperFlags: [EMR_SETMAPPERFLAGS, 1], SetMapMode: [EMR_SETMAPMODE, 1], SetBkMode: [EMR_SETBKMODE, 1],
  SetPolyFillMode: [EMR_SETPOLYFILLMODE, 1], SetROP2: [EMR_SETROP2, 1], SetStretchBltMode: [EMR_SETSTRETCHBLTMODE, 1], SetTextAlign: [EMR_SETTEXTALIGN, 1],
  SetTextColor: [EMR_SETTEXTCOLOR, 1], SetBkColor: [EMR_SETBKCOLOR, 1], OffsetClipRgn: [EMR_OFFSETCLIPRGN, 2], MoveToEx: [EMR_MOVETOEX, 2],
  ExcludeClipRect: [EMR_EXCLUDECLIPRECT, 4], IntersectClipRect: [EMR_INTERSECTCLIPRECT, 4], SaveDC: [EMR_SAVEDC, 0], RealizePalette: [EMR_REALIZEPALETTE, 0],
  SetArcDirection: [EMR_SETARCDIRECTION, 1], SetMiterLimit: [EMR_SETMITERLIMIT, 1], BeginPath: [EMR_BEGINPATH, 0], EndPath: [EMR_ENDPATH, 0],
  CloseFigure: [EMR_CLOSEFIGURE, 0], FlattenPath: [EMR_FLATTENPATH, 0], WidenPath: [EMR_WIDENPATH, 0], SelectClipPath: [EMR_SELECTCLIPPATH, 1],
  AbortPath: [EMR_ABORTPATH, 0],
};
/** Figures in a box, with the number of arguments behind it */
const BOX_CALLS: Record<string, [number, number]> = {
  Rectangle: [EMR_RECTANGLE, 0], Ellipse: [EMR_ELLIPSE, 0], RoundRect: [EMR_ROUNDRECT, 2], Arc: [EMR_ARC, 4], Chord: [EMR_CHORD, 4], Pie: [EMR_PIE, 4], ArcTo: [EMR_ARCTO, 4],
};
const POLY_CALLS: Record<string, number> = {
  Polygon: EMR_POLYGON, Polyline: EMR_POLYLINE, PolyBezier: EMR_POLYBEZIER, PolylineTo: EMR_POLYLINETO, PolyBezierTo: EMR_POLYBEZIERTO,
};
const GM_COMPATIBLE = 1, PATCOPY = 0x00F00021, DSTINVERT = 0x00550009, SYSTEM_COLORS = 30, DIB_RGB_COLORS = 0, RGN_COPY = 5;
const TA_UPDATECP = 1, TA_RIGHT = 2, TA_CENTER = 6, TA_BOTTOM = 8, TA_BASELINE = 24, ETO_OPAQUE = 2, ETO_CLIPPED = 4;
const IDENTITY = [1, 0, 0, 1, 0, 0].map(floatBits), POLY_TEXT_DX = 76;

/** Makes the drawing functions record when they are called for an enhanced metafile */
export function recordEnhancedCalls(emu: Emulator, find: (hdc: number) => EnhancedRecorder | undefined, recorders: () => Iterable<EnhancedRecorder>): void {
  const { memory } = emu, gdi = (name: string, ...args: number[]) => emu.callApi(`GDI32.DLL:${name}`, ...args);
  type Arg = (i: number) => number;
  /** `run` calls the function itself, which keeps the state of the device context; it draws on a bitmap nobody sees */
  const hook = (name: string, record: (to: EnhancedRecorder, arg: Arg, dc: DCInfo, run: () => number) => number, dll = 'GDI32.DLL') => {
    const def = emu.apiDefs.get(`${dll}:${name}`);
    if (!def) return; // without USER32
    const { handler } = def;
    def.handler = () => {
      const to = find(emu.readArg(0)), dc = to && emu.getDC(emu.readArg(0));
      return to && dc ? record(to, i => emu.readArg(i), dc, () => handler(emu) ?? 0) : handler(emu);
    };
  };
  const list = (count: number, arg: Arg, from = 1) => Array.from({ length: count }, (_, i) => arg(from + i));
  const ints = (at: number, count: number) => Array.from({ length: Math.max(0, count) }, (_, i) => memory.readI32(at + i * 4));
  const pairs = (values: number[]): Point[] => Array.from({ length: values.length >> 1 }, (_, i) => ({ x: values[i * 2] | 0, y: values[i * 2 + 1] | 0 }));
  /** The area that logical points take in pixels; inside a path nothing is drawn yet */
  const area = (to: EnhancedRecorder, dc: DCInfo, points: Point[], lines = false): number[] => {
    if (dc.path?.open) return [0, 0, -1, -1];
    const pen = lines ? emu.getPen(dc.selectedPen) : null, width = pen && (!pen.cosmetic || pen.style & PS_GEOMETRIC) ? pen.width * Math.abs(scaleOf(dc).x) : 0;
    return to.cover(points.map(({ x, y }) => logicalToDevice(dc, x, y)), width > 1 ? width / 2 : 0);
  };
  const rect = (x: number, y: number, width: number, height: number): Point[] => [{ x, y }, { x: x + width - Math.sign(width), y: y + height - Math.sign(height) }];

  for (const [name, [type, count]] of Object.entries(STATE_CALLS)) {
    hook(name, (to, arg, _, run) => {
      const numbers = list(count, arg), result = run();
      if (result || name.startsWith('Set')) to.add(type, numbers);
      return result;
    });
  }
  for (const [name, key, type] of [['OffsetWindowOrgEx', 'windowOrg', EMR_SETWINDOWORGEX], ['OffsetViewportOrgEx', 'viewportOrg', EMR_SETVIEWPORTORGEX]] as const) {
    hook(name, (to, _arg, dc, run) => {
      const result = run();
      to.add(type, [dc[`${key}X`] ?? 0, dc[`${key}Y`] ?? 0]);
      return result;
    });
  }
  hook('RestoreDC', (to, arg, dc, run) => {
    const level = arg(1) | 0, depth = dc.saved?.length ?? 0, result = run();
    if (result) to.add(EMR_RESTOREDC, [level > 0 ? level - depth - 1 : level]);
    return result;
  });

  // Objects
  hook('SelectObject', (to, arg, _, run) => {
    const region = emu.handles.getType(arg(1)) === 'region', object = region ? null : to.object(arg(1));
    if (region) selectRegion(to, arg(1), RGN_COPY);
    else if (object !== null) to.add(EMR_SELECTOBJECT, [object]);
    return run();
  });
  hook('SelectPalette', (to, arg, _, run) => {
    const object = to.object(arg(1));
    if (object !== null) to.add(EMR_SELECTPALETTE, [object]);
    return run();
  });
  const forAll = (name: string, record: (to: EnhancedRecorder, arg: Arg) => void) => {
    const def = emu.apiDefs.get(`GDI32.DLL:${name}`)!, { handler } = def;
    def.handler = () => {
      for (const to of recorders()) record(to, i => emu.readArg(i));
      return handler(emu);
    };
  };
  forAll('DeleteObject', (to, arg) => to.deleted(arg(0)));
  forAll('SetPaletteEntries', (to, arg) => { // (palette, first, count, entries)
    const object = to.known(arg(0));
    if (object) to.add(EMR_SETPALETTEENTRIES, [object, arg(1), arg(2)], memory.slice(arg(3), arg(2) * 4));
  });
  forAll('ResizePalette', (to, arg) => {
    const object = to.known(arg(0));
    if (object) to.add(EMR_RESIZEPALETTE, [object, arg(1)]);
  });

  // Figures
  for (const [name, [type, count]] of Object.entries(BOX_CALLS)) {
    hook(name, (to, arg, dc, run) => {
      const [x0, y0, x1, y1] = list(4, arg).map(value => value | 0);
      const box = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1) - 1, Math.max(y0, y1) - 1];
      area(to, dc, pairs(box), true);
      to.add(type, [...box, ...list(count, arg, 5)]);
      return name === 'ArcTo' || dc.path?.open ? run() : 1;
    });
  }
  hook('LineTo', (to, arg, dc, run) => {
    area(to, dc, [{ x: dc.penPosX, y: dc.penPosY }, { x: arg(1) | 0, y: arg(2) | 0 }], true);
    to.add(EMR_LINETO, list(2, arg));
    return run();
  });
  hook('AngleArc', (to, arg, dc, run) => {
    const [x, y, radius] = list(3, arg).map(value => value | 0);
    area(to, dc, [{ x: dc.penPosX, y: dc.penPosY }, { x: x - radius, y: y - radius }, { x: x + radius, y: y + radius }], true);
    to.add(EMR_ANGLEARC, list(5, arg));
    return run();
  });
  for (const [name, type] of Object.entries(POLY_CALLS)) {
    hook(name, (to, arg, dc, run) => {
      const count = arg(2), values = ints(arg(1), count * 2), moves = name.endsWith('To');
      if (count < (moves ? 1 : 2)) return 0;
      to.add(type, [...area(to, dc, [...pairs(values), ...(moves ? [{ x: dc.penPosX, y: dc.penPosY }] : [])], true), count, ...values]);
      return moves || dc.path?.open ? run() : 1;
    });
  }
  for (const [name, type] of [['PolyPolygon', EMR_POLYPOLYGON], ['PolyPolyline', EMR_POLYPOLYLINE]] as const) {
    hook(name, (to, arg, dc, run) => {
      const sizes = ints(arg(2), arg(3)), total = sizes.reduce((sum, size) => sum + size, 0), values = ints(arg(1), total * 2);
      to.add(type, [...area(to, dc, pairs(values), true), sizes.length, total, ...sizes, ...values]);
      return dc.path?.open ? run() : 1;
    });
  }
  hook('PolyDraw', (to, arg, dc, run) => {
    const values = ints(arg(1), arg(3) * 2);
    to.add(EMR_POLYDRAW, [...area(to, dc, [...pairs(values), { x: dc.penPosX, y: dc.penPosY }], true), arg(3), ...values], memory.slice(arg(2), arg(3)));
    return run();
  });
  for (const [name, type] of [['FillPath', EMR_FILLPATH], ['StrokePath', EMR_STROKEPATH], ['StrokeAndFillPath', EMR_STROKEANDFILLPATH]] as const) {
    hook(name, (to, _arg, dc, run) => {
      const pen = name === 'FillPath' ? 0 : (emu.getPen(dc.selectedPen)?.width ?? 0) * Math.abs(scaleOf(dc).x) / 2, points = dc.path?.open ? [] : dc.path?.points ?? [];
      const bounds = to.cover(points, pen > 0.5 ? pen : 0), result = run();
      if (result) to.add(type, bounds);
      return result;
    });
  }
  for (const name of ['SetPixel', 'SetPixelV']) {
    hook(name, (to, arg, dc) => {
      area(to, dc, pairs(list(2, arg)));
      to.add(EMR_SETPIXELV, list(3, arg));
      return name === 'SetPixel' ? arg(3) : 1;
    });
  }
  hook('ExtFloodFill', (to, arg, dc) => { area(to, dc, pairs(list(2, arg))); to.add(EMR_EXTFLOODFILL, list(4, arg)); return 1; });
  hook('FloodFill', (to, arg, dc) => { area(to, dc, pairs(list(2, arg))); to.add(EMR_EXTFLOODFILL, [...list(3, arg), 0]); return 1; });

  // Regions
  const regionData = (handle: number): Uint8Array => {
    const size = gdi('GetRegionData', handle, 0, 0);
    return size ? withScratch(emu, size, at => (gdi('GetRegionData', handle, size, at), memory.slice(at, size))) : new Uint8Array(0);
  };
  const regionArea = (to: EnhancedRecorder, dc: DCInfo, data: Uint8Array): number[] => {
    const view = new DataView(data.buffer, data.byteOffset, data.length), box = [16, 20, 24, 28].map(at => view.getInt32(at, true));
    return area(to, dc, pairs(box));
  };
  function selectRegion(to: EnhancedRecorder, handle: number, mode: number): void {
    const data = handle ? regionData(handle) : new Uint8Array(0);
    to.add(EMR_EXTSELECTCLIPRGN, [data.length, mode], data);
  }
  hook('SelectClipRgn', (to, arg, _, run) => { selectRegion(to, arg(1), RGN_COPY); return run(); });
  hook('ExtSelectClipRgn', (to, arg, _, run) => { selectRegion(to, arg(1), arg(2)); return run(); });
  for (const [name, type] of [['PaintRgn', EMR_PAINTRGN], ['InvertRgn', EMR_INVERTRGN], ['FillRgn', EMR_FILLRGN], ['FrameRgn', EMR_FRAMERGN]] as const) {
    hook(name, (to, arg, dc) => {
      const data = regionData(arg(1)), brush = type === EMR_FILLRGN || type === EMR_FRAMERGN ? to.object(arg(2)) : 0;
      if (!data.length || brush === null) return 0;
      to.add(type, [...regionArea(to, dc, data), data.length, ...(brush ? [brush] : []), ...(type === EMR_FRAMERGN ? list(2, arg, 3) : [])], data);
      return 1;
    });
  }

  // Text, always in Unicode
  const text = (to: EnhancedRecorder, dc: DCInfo, x: number, y: number, options: number, box: number, string: string, spacing: number[] | null): number => {
    const hdc = emu.readArg(0), count = string.length, characters = utf16(string), align = dc.textAlign ?? 0, height = cellHeight(emu, hdc);
    const widths = spacing ?? withScratch(emu, characters.length + count * 4 + 20, at => {
      const ends = at + 12 + 4, chars = ends + count * 4;
      memory.copyFrom(chars, characters);
      gdi('GetTextExtentExPointW', hdc, chars, count, 0x7FFF, at + 12, ends, at);
      const sums = ints(ends, count);
      return sums.map((end, i) => end - (sums[i - 1] ?? 0));
    });
    const width = widths.reduce((sum, value) => sum + value, 0), edges = box ? ints(box, 4) : [0, 0, -1, -1];
    const from = align & TA_UPDATECP ? { x: dc.penPosX, y: dc.penPosY } : { x, y }, side = align & TA_CENTER, above = align & TA_BASELINE;
    const left = side === TA_CENTER ? from.x - (width >> 1) : side === TA_RIGHT ? from.x - width : from.x;
    const line = height / Math.abs(scaleOf(dc).y) * (Math.sign(scaleOf(dc).y) || 1), top = above === TA_BASELINE ? from.y - line * 0.8 : above === TA_BOTTOM ? from.y - line : from.y;
    const shown = count ? rect(left, Math.round(top), width, Math.round(line)) : [];
    const bounds = area(to, dc, [...(box && options & ETO_OPAQUE ? pairs(edges) : []), ...(box && options & ETO_CLIPPED ? pairs(edges) : shown)]);
    const scale = scaleOf(dc), millimeters = [gdi('GetDeviceCaps', hdc, 4) / emu.screenWidth, gdi('GetDeviceCaps', hdc, 6) / emu.screenHeight];
    to.add(EMR_EXTTEXTOUTW, [
      ...bounds, GM_COMPATIBLE, floatBits(Math.abs(scale.x) * millimeters[0] * PER_MILLIMETER), floatBits(Math.abs(scale.y) * millimeters[1] * PER_MILLIMETER),
      x, y, count, POLY_TEXT_DX, options, ...edges, POLY_TEXT_DX + (characters.length + 3 & ~3),
    ], characters, new Uint8Array(Int32Array.from(widths).buffer));
    return 1;
  };
  for (const [suffix, wide] of [['A', false], ['W', true]] as const) {
    const read = (at: number, count: number) => (!at || (count | 0) <= 0 ? ''
      : wide ? String.fromCharCode(...Array.from({ length: count }, (_, i) => memory.readU16(at + i * 2))) : readTextA(emu, emu.readArg(0), at, count));
    hook(`TextOut${suffix}`, (to, arg, dc, run) => {
      const result = text(to, dc, arg(1), arg(2), 0, 0, read(arg(3), arg(4)), null);
      return dc.path?.open || (dc.textAlign ?? 0) & TA_UPDATECP ? run() : result;
    });
    hook(`ExtTextOut${suffix}`, (to, arg, dc, run) => {
      const string = read(arg(5), arg(6)), spacing = arg(7) && string.length === arg(6) ? ints(arg(7), string.length) : null;
      const result = text(to, dc, arg(1), arg(2), arg(3), arg(4), string, spacing);
      return dc.path?.open || (dc.textAlign ?? 0) & TA_UPDATECP ? run() : result;
    });
  }

  // Pictures
  const HEADER = 8;
  /** Offsets and sizes of a DIB that stands at `start` in a record */
  const places = (dib: Uint8Array | null, start: number): number[] => {
    if (!dib) return [0, 0, 0, 0];
    const header = dibHeaderSizeOf(dib);
    return [start, header, start + header, dib.length - header];
  };
  const source = (hdc: number): DCInfo | null => emu.handles.get<DCInfo>(hdc);
  const picture = (hdc: number) => { const bitmap = source(hdc)?.selectedBitmap; return bitmap ? bitmapDib(emu, bitmap) : null; };
  const none = new Uint8Array(0);
  /** Position and size in a source, in its pixels */
  const inSource = (hdc: number, x: number, y: number, width: number, height: number): number[] => {
    const dc = source(hdc);
    if (!dc) return [x, y, width, height];
    const from = logicalToDevice(dc, x | 0, y | 0), scale = scaleOf(dc);
    return [from.x, from.y, Math.round((width | 0) * scale.x), Math.round((height | 0) * scale.y)];
  };
  const fill = (to: EnhancedRecorder, dc: DCInfo, rop: number, x: number, y: number, width: number, height: number) =>
    to.add(EMR_BITBLT, [...area(to, dc, rect(x, y, width, height)), x, y, width, height, rop, 0, 0, ...IDENTITY, 0, 0, 0, 0, 0, 0]);
  hook('PatBlt', (to, arg, dc) => { fill(to, dc, arg(5), arg(1) | 0, arg(2) | 0, arg(3) | 0, arg(4) | 0); return 1; });
  hook('BitBlt', (to, arg, dc) => {
    const [x, y, width, height] = list(4, arg).map(value => value | 0), dib = picture(arg(5)), [sx, sy] = inSource(arg(5), arg(6), arg(7), width, height);
    if (!dib) { fill(to, dc, arg(8), x, y, width, height); return 1; }
    const start = HEADER + 92;
    to.add(EMR_BITBLT, [...area(to, dc, rect(x, y, width, height)), x, y, width, height, arg(8), sx, sy, ...IDENTITY, source(arg(5))?.bkColor ?? 0, DIB_RGB_COLORS, ...places(dib, start)], dib);
    return 1;
  });
  hook('StretchBlt', (to, arg, dc) => {
    const [x, y, width, height] = list(4, arg).map(value => value | 0), dib = picture(arg(5)), [sx, sy, sw, sh] = inSource(arg(5), arg(6), arg(7), arg(8), arg(9));
    if (!dib) { fill(to, dc, arg(10), x, y, width, height); return 1; }
    to.add(EMR_STRETCHBLT, [
      ...area(to, dc, rect(x, y, width, height)), x, y, width, height, arg(10), sx, sy, ...IDENTITY, source(arg(5))?.bkColor ?? 0, DIB_RGB_COLORS, ...places(dib, HEADER + 100), sw, sh,
    ], dib);
    return 1;
  });
  hook('MaskBlt', (to, arg, dc) => { // (dc, x, y, width, height, source, x, y, mask, x, y, operations)
    const [x, y, width, height] = list(4, arg).map(value => value | 0), dib = picture(arg(5)), mask = arg(8) ? bitmapDib(emu, arg(8)) : null;
    if (!dib) return 0;
    const [sx, sy] = inSource(arg(5), arg(6), arg(7), width, height), start = HEADER + 120;
    to.add(EMR_MASKBLT, [
      ...area(to, dc, rect(x, y, width, height)), x, y, width, height, arg(11), sx, sy, ...IDENTITY, source(arg(5))?.bkColor ?? 0, DIB_RGB_COLORS, ...places(dib, start),
      arg(9), arg(10), DIB_RGB_COLORS, ...places(mask, start + (dib.length + 3 & ~3)),
    ], dib, mask ?? none);
    return 1;
  });
  hook('PlgBlt', (to, arg, dc) => { // (dc, three corners, source, x, y, width, height, mask, x, y)
    const corners = ints(arg(1), 6), dib = picture(arg(2)), mask = arg(7) ? bitmapDib(emu, arg(7)) : null, start = HEADER + 132;
    if (!dib) return 0;
    const [a, b, c] = pairs(corners), bounds = area(to, dc, [a, b, c, { x: b.x + c.x - a.x, y: b.y + c.y - a.y }]);
    to.add(EMR_PLGBLT, [
      ...bounds, ...corners, ...inSource(arg(2), arg(3), arg(4), arg(5), arg(6)), ...IDENTITY, source(arg(2))?.bkColor ?? 0, DIB_RGB_COLORS, ...places(dib, start),
      arg(8), arg(9), DIB_RGB_COLORS, ...places(mask, start + (dib.length + 3 & ~3)),
    ], dib, mask ?? none);
    return 1;
  });
  hook('StretchDIBits', (to, arg, dc) => {
    const [x, y, width, height, sx, sy, sw, sh, bits, info, usage, rop] = list(12, arg), dib = programDib(emu, info, bits, usage);
    to.add(EMR_STRETCHDIBITS, [...area(to, dc, rect(x | 0, y | 0, width | 0, height | 0)), x, y, sx, sy, sw, sh, ...places(dib, HEADER + 72), usage, rop, width, height], dib);
    return Math.abs(sh | 0);
  });
  hook('SetDIBitsToDevice', (to, arg, dc) => {
    const [x, y, width, height, sx, sy, first, lines, bits, info, usage] = list(11, arg), dib = programDib(emu, info, bits, usage);
    to.add(EMR_SETDIBITSTODEVICE, [...area(to, dc, rect(x | 0, y | 0, width | 0, height | 0)), x, y, sx, sy, width, height, ...places(dib, HEADER + 68), usage, first, lines], dib);
    return lines;
  });

  // Rectangles that USER32 fills with a brush
  const withBrush = (to: EnhancedRecorder, dc: DCInfo, brush: number, draw: () => void) => {
    const color = brush <= SYSTEM_COLORS ? emu.callApi('USER32.DLL:GetSysColorBrush', brush - 1) : brush, object = to.object(color), before = to.object(dc.selectedBrush);
    if (object !== null) to.add(EMR_SELECTOBJECT, [object]);
    draw();
    if (object !== null && before !== null) to.add(EMR_SELECTOBJECT, [before]);
  };
  hook('FillRect', (to, arg, dc) => {
    const [left, top, right, bottom] = ints(arg(1), 4);
    withBrush(to, dc, arg(2), () => fill(to, dc, PATCOPY, left, top, right - left, bottom - top));
    return 1;
  }, 'USER32.DLL');
  hook('InvertRect', (to, arg, dc) => {
    const [left, top, right, bottom] = ints(arg(1), 4);
    fill(to, dc, DSTINVERT, left, top, right - left, bottom - top);
    return 1;
  }, 'USER32.DLL');
  hook('FrameRect', (to, arg, dc) => {
    const [left, top, right, bottom] = ints(arg(1), 4);
    withBrush(to, dc, arg(2), () => {
      fill(to, dc, PATCOPY, left, top, right - left, 1);
      fill(to, dc, PATCOPY, left, bottom - 1, right - left, 1);
      fill(to, dc, PATCOPY, left, top, 1, bottom - top);
      fill(to, dc, PATCOPY, right - 1, top, 1, bottom - top);
    });
    return 1;
  }, 'USER32.DLL');

  emu.registerDll('GDI32.DLL').register('GdiComment', 3, () => { // (dc, size, data)
    const to = find(emu.readArg(0));
    to?.add(EMR_GDICOMMENT, [emu.readArg(1)], memory.slice(emu.readArg(2), emu.readArg(1)));
    return to ? 1 : 0;
  });
}
