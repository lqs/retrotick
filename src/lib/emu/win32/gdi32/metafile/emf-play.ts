import type { Emulator } from '../../../emulator';
import { ALTERNATE, MM_ANISOTROPIC, OPAQUE } from '../../types';
import { combineBy } from '../clip';
import { moveOrigin } from '../dc-state';
import { UNITS_PER_MM } from '../map-mode';
import { boxShape, combine, EVERYWHERE, inBoth, type Shape } from '../region-shape';
import { scaleOf } from '../scaling';
import type { DCInfo, RegionInfo } from '../types';
import {
  AT_DEVICE, AT_FRAME, AT_HANDLES, AT_MILLIMETERS, EMR_ABORTPATH, EMR_ANGLEARC, EMR_ARC, EMR_ARCTO, EMR_BEGINPATH, EMR_BITBLT, EMR_CHORD, EMR_CLOSEFIGURE,
  EMR_CREATEBRUSHINDIRECT, EMR_CREATEDIBPATTERNBRUSHPT, EMR_CREATEMONOBRUSH, EMR_CREATEPALETTE, EMR_CREATEPEN, EMR_DELETEOBJECT, EMR_ELLIPSE, EMR_ENDPATH,
  EMR_EOF, EMR_EXCLUDECLIPRECT, EMR_EXTCREATEFONTINDIRECTW, EMR_EXTCREATEPEN, EMR_EXTFLOODFILL, EMR_EXTSELECTCLIPRGN, EMR_EXTTEXTOUTA, EMR_EXTTEXTOUTW,
  EMR_FILLPATH, EMR_FILLRGN, EMR_FLATTENPATH, EMR_FRAMERGN, EMR_INTERSECTCLIPRECT, EMR_INVERTRGN, EMR_LINETO, EMR_MASKBLT, EMR_MODIFYWORLDTRANSFORM, EMR_MOVETOEX,
  EMR_OFFSETCLIPRGN, EMR_PAINTRGN, EMR_PIE, EMR_PLGBLT, EMR_POLYBEZIER, EMR_POLYBEZIER16, EMR_POLYBEZIERTO, EMR_POLYBEZIERTO16, EMR_POLYDRAW, EMR_POLYDRAW16,
  EMR_POLYGON, EMR_POLYGON16, EMR_POLYLINE, EMR_POLYLINE16, EMR_POLYLINETO, EMR_POLYLINETO16, EMR_POLYPOLYGON, EMR_POLYPOLYGON16, EMR_POLYPOLYLINE,
  EMR_POLYPOLYLINE16, EMR_POLYTEXTOUTA, EMR_POLYTEXTOUTW, EMR_REALIZEPALETTE, EMR_RECTANGLE, EMR_RESIZEPALETTE, EMR_RESTOREDC, EMR_ROUNDRECT, EMR_SAVEDC,
  EMR_SCALEVIEWPORTEXTEX, EMR_SCALEWINDOWEXTEX, EMR_SELECTCLIPPATH, EMR_SELECTOBJECT, EMR_SELECTPALETTE, EMR_SETARCDIRECTION, EMR_SETBKCOLOR, EMR_SETBKMODE,
  EMR_SETBRUSHORGEX, EMR_SETDIBITSTODEVICE, EMR_SETMAPMODE, EMR_SETMAPPERFLAGS, EMR_SETMITERLIMIT, EMR_SETPALETTEENTRIES, EMR_SETPIXELV, EMR_SETPOLYFILLMODE,
  EMR_SETROP2, EMR_SETSTRETCHBLTMODE, EMR_SETTEXTALIGN, EMR_SETTEXTCOLOR, EMR_SETVIEWPORTEXTEX, EMR_SETVIEWPORTORGEX, EMR_SETWINDOWEXTEX, EMR_SETWINDOWORGEX,
  EMR_SETWORLDTRANSFORM, EMR_STRETCHBLT, EMR_STRETCHDIBITS, EMR_STROKEANDFILLPATH, EMR_STROKEPATH, EMR_WIDENPATH, PER_MILLIMETER, RECORD_HEADER, STOCK_OBJECT,
} from './emf-format';
import { SIZEOF_BITMAPINFOHEADER, withScratch, type Metafile } from './format';

/** From one coordinate system to another, without turning */
export interface Transform { sx: number; sy: number; x: number; y: number }
const SAME: Transform = { sx: 1, sy: 1, x: 0, y: 0 };
const chain = (first: Transform, then: Transform): Transform =>
  ({ sx: first.sx * then.sx, sy: first.sy * then.sy, x: first.x * then.sx + then.x, y: first.y * then.sy + then.y });

const BLACK_PEN = STOCK_OBJECT + 7, WHITE_BRUSH = STOCK_OBJECT, DEVICE_DEFAULT_FONT = STOCK_OBJECT + 14, DEFAULT_PALETTE = STOCK_OBJECT + 15;
const OBJ_PAL = 5, RGN_COPY = 5, R2_COPYPEN = 13, BLACKONWHITE = 1, WHITE = 0xFFFFFF, AD_COUNTERCLOCKWISE = 1, MITER_LIMIT = 0x41200000;
const MWT_IDENTITY = 1, MWT_LEFTMULTIPLY = 2, MWT_RIGHTMULTIPLY = 3, CBM_INIT = 4;

const STATE_CALLS: Record<number, [string, number]> = {
  [EMR_SETBKMODE]: ['SetBkMode', 1], [EMR_SETPOLYFILLMODE]: ['SetPolyFillMode', 1], [EMR_SETROP2]: ['SetROP2', 1], [EMR_SETSTRETCHBLTMODE]: ['SetStretchBltMode', 1],
  [EMR_SETTEXTALIGN]: ['SetTextAlign', 1], [EMR_SETTEXTCOLOR]: ['SetTextColor', 1], [EMR_SETBKCOLOR]: ['SetBkColor', 1], [EMR_SETMAPPERFLAGS]: ['SetMapperFlags', 1],
  [EMR_SETARCDIRECTION]: ['SetArcDirection', 1], [EMR_SETMITERLIMIT]: ['SetMiterLimit', 1], [EMR_MOVETOEX]: ['MoveToEx', 2], [EMR_LINETO]: ['LineTo', 2],
  [EMR_SETPIXELV]: ['SetPixelV', 3], [EMR_EXTFLOODFILL]: ['ExtFloodFill', 4], [EMR_ANGLEARC]: ['AngleArc', 5], [EMR_REALIZEPALETTE]: ['RealizePalette', 0],
  [EMR_BEGINPATH]: ['BeginPath', 0], [EMR_ENDPATH]: ['EndPath', 0], [EMR_CLOSEFIGURE]: ['CloseFigure', 0], [EMR_FLATTENPATH]: ['FlattenPath', 0],
  [EMR_WIDENPATH]: ['WidenPath', 0], [EMR_ABORTPATH]: ['AbortPath', 0], [EMR_SELECTCLIPPATH]: ['SelectClipPath', 1], [EMR_FILLPATH]: ['FillPath', 0],
  [EMR_STROKEPATH]: ['StrokePath', 0], [EMR_STROKEANDFILLPATH]: ['StrokeAndFillPath', 0], [EMR_EXCLUDECLIPRECT]: ['ExcludeClipRect', 4],
  [EMR_INTERSECTCLIPRECT]: ['IntersectClipRect', 4],
};
/** Changes of the mapping, which are made on a device context like the one of the recording */
const MAPPING_CALLS: Record<number, [string, number]> = {
  [EMR_SETWINDOWEXTEX]: ['SetWindowExtEx', 2], [EMR_SETWINDOWORGEX]: ['SetWindowOrgEx', 2], [EMR_SETVIEWPORTEXTEX]: ['SetViewportExtEx', 2],
  [EMR_SETVIEWPORTORGEX]: ['SetViewportOrgEx', 2], [EMR_SCALEVIEWPORTEXTEX]: ['ScaleViewportExtEx', 4], [EMR_SCALEWINDOWEXTEX]: ['ScaleWindowExtEx', 4],
  [EMR_SETMAPMODE]: ['SetMapMode', 1],
};
const BOX_CALLS: Record<number, [string, number]> = {
  [EMR_RECTANGLE]: ['Rectangle', 0], [EMR_ELLIPSE]: ['Ellipse', 0], [EMR_ROUNDRECT]: ['RoundRect', 2], [EMR_ARC]: ['Arc', 4], [EMR_CHORD]: ['Chord', 4],
  [EMR_PIE]: ['Pie', 4], [EMR_ARCTO]: ['ArcTo', 4],
};
/** Name of the function and whether the points have 16 bits */
const POLY_CALLS: Record<number, [string, boolean]> = {
  [EMR_POLYGON]: ['Polygon', false], [EMR_POLYLINE]: ['Polyline', false], [EMR_POLYBEZIER]: ['PolyBezier', false], [EMR_POLYLINETO]: ['PolylineTo', false],
  [EMR_POLYBEZIERTO]: ['PolyBezierTo', false], [EMR_POLYGON16]: ['Polygon', true], [EMR_POLYLINE16]: ['Polyline', true], [EMR_POLYBEZIER16]: ['PolyBezier', true],
  [EMR_POLYLINETO16]: ['PolylineTo', true], [EMR_POLYBEZIERTO16]: ['PolyBezierTo', true],
};
const GROUP_CALLS: Record<number, [string, boolean]> = {
  [EMR_POLYPOLYGON]: ['PolyPolygon', false], [EMR_POLYPOLYLINE]: ['PolyPolyline', false], [EMR_POLYPOLYGON16]: ['PolyPolygon', true], [EMR_POLYPOLYLINE16]: ['PolyPolyline', true],
};

/** How the mapping reaches the device context that is drawn on */
export type ApplyMapping = (dc: DCInfo, mapping: Transform) => void;

const SNAP = 1e-4;
const applyDirectly: ApplyMapping = (dc, { sx, sy, x, y }) => {
  const whole = (scale: number) => (Math.abs(Math.abs(scale) - 1) < SNAP ? Math.sign(scale) : scale || 1);
  dc.mapMode = MM_ANISOTROPIC;
  dc.windowExtX = dc.windowExtY = 1;
  dc.viewportExtX = whole(sx);
  dc.viewportExtY = whole(sy);
  moveOrigin(dc, 'windowOrg', 0, 0);
  moveOrigin(dc, 'viewportOrg', Math.round(x), Math.round(y));
};

/** Plays the records of an enhanced metafile in a device context */
export class EnhancedPlayer {
  private gdi = (name: string, ...args: number[]) => this.emu.callApi(`GDI32.DLL:${name}`, ...args);
  /** Keeps the mapping modes that the metafile sets */
  private shadow: number;
  private world: Transform = SAME;
  private worlds: Transform[] = [];
  private clip: Shape | null;
  private device: number[];
  private millimeters: number[];

  /** `placement`: from pixels of the recording to those of the device context */
  constructor(private emu: Emulator, private hdc: number, header: number | null, private placement: Transform, private apply: ApplyMapping = applyDirectly) {
    const { memory } = emu;
    this.shadow = this.gdi('CreateCompatibleDC', 0);
    this.clip = emu.getDC(hdc)?.clip ?? null;
    this.device = header === null ? [emu.screenWidth, emu.screenHeight] : [memory.readU32(header + AT_DEVICE), memory.readU32(header + AT_DEVICE + 4)];
    this.millimeters = header === null ? [1, 1] : [memory.readU32(header + AT_MILLIMETERS), memory.readU32(header + AT_MILLIMETERS + 4)];
    if (header !== null) this.remap();
  }

  end(): void { this.gdi('DeleteDC', this.shadow); }

  private remap(): void {
    const dc = this.emu.getDC(this.hdc), from = this.emu.getDC(this.shadow);
    if (!dc || !from) return;
    const { x: sx, y: sy } = scaleOf(from);
    const page: Transform = { sx, sy, x: (from.viewportOrgX ?? 0) - (from.windowOrgX ?? 0) * sx, y: (from.viewportOrgY ?? 0) - (from.windowOrgY ?? 0) * sy };
    this.apply(dc, chain(chain(this.world, page), this.placement));
  }

  /** PlayEnhMetaFileRecord: `table` holds the handles of the objects made so far */
  play(record: number, table: number, objects: number): boolean {
    const { emu, hdc, gdi } = this, { memory } = emu;
    const type = memory.readU32(record), size = memory.readU32(record + 4), body = record + RECORD_HEADER;
    const int = (i: number) => memory.readI32(body + i * 4), long = (i: number) => memory.readU32(body + i * 4);
    const list = (from: number, count: number) => Array.from({ length: count }, (_, i) => int(from + i));
    const object = (number: number) => (number & STOCK_OBJECT ? number : number < objects ? memory.readU32(table + number * 4) : 0);
    const keep = (number: number, handle: number): boolean => {
      if (!number || number >= objects) return false;
      memory.writeU32(table + number * 4, handle);
      return handle !== 0;
    };
    /** Points at a place in the record, with 32 bits */
    const withPoints = (at: number, count: number, short: boolean, use: (points: number) => number): boolean => {
      if (!short) return use(at) !== 0;
      return withScratch(emu, count * 8, points => {
        for (let i = 0; i < count * 2; i++) memory.writeU32(points + i * 4, (memory.readU16(at + i * 2) << 16 >> 16) >>> 0);
        return use(points);
      }) !== 0;
    };

    if (STATE_CALLS[type]) {
      const [name, count] = STATE_CALLS[type];
      return gdi(name, hdc, ...list(0, count), 0) !== 0;
    }
    if (MAPPING_CALLS[type]) {
      const [name, count] = MAPPING_CALLS[type], result = gdi(name, this.shadow, ...list(0, count), 0), dc = emu.getDC(this.shadow);
      const units = type === EMR_SETMAPMODE && UNITS_PER_MM[int(0)];
      if (dc && units) { // measures of the device that the metafile was made for
        [dc.windowExtX, dc.windowExtY] = this.millimeters.map(value => Math.round(value * units));
        [dc.viewportExtX, dc.viewportExtY] = [this.device[0], -this.device[1]];
      }
      this.remap();
      return result !== 0;
    }
    if (BOX_CALLS[type]) { // the last pixels are part of the box here
      const [name, count] = BOX_CALLS[type], [left, top, right, bottom] = list(0, 4);
      return gdi(name, hdc, left, top, right + 1, bottom + 1, ...list(4, count)) !== 0;
    }
    if (POLY_CALLS[type]) {
      const [name, short] = POLY_CALLS[type];
      return withPoints(body + 20, long(4), short, points => gdi(name, hdc, points, long(4)));
    }
    if (GROUP_CALLS[type]) {
      const [name, short] = GROUP_CALLS[type], groups = long(4);
      return withPoints(body + 24 + groups * 4, long(5), short, points => gdi(name, hdc, points, body + 24, groups));
    }

    switch (type) {
      case EMR_EOF: return true;
      case EMR_POLYDRAW: case EMR_POLYDRAW16: {
        const count = long(4), short = type === EMR_POLYDRAW16, points = body + 20;
        return withPoints(points, count, short, at => gdi('PolyDraw', hdc, at, points + count * (short ? 4 : 8), count));
      }
      case EMR_SAVEDC:
        gdi('SaveDC', this.shadow);
        this.worlds.push(this.world);
        return gdi('SaveDC', hdc) !== 0;
      case EMR_RESTOREDC: {
        if (int(0) >= 0 || -int(0) > this.worlds.length) return false;
        gdi('RestoreDC', this.shadow, int(0));
        this.world = this.worlds.splice(int(0))[0];
        const result = gdi('RestoreDC', hdc, int(0));
        this.remap();
        return result !== 0;
      }
      case EMR_SETWORLDTRANSFORM: this.world = this.transform(body); this.remap(); return true;
      case EMR_MODIFYWORLDTRANSFORM: {
        const change = this.transform(body), mode = long(6);
        if (mode < MWT_IDENTITY || mode > MWT_RIGHTMULTIPLY + 1) return false;
        this.world = mode === MWT_IDENTITY ? SAME : mode === MWT_LEFTMULTIPLY ? chain(change, this.world) : mode === MWT_RIGHTMULTIPLY ? chain(this.world, change) : change;
        this.remap();
        return true;
      }
      case EMR_SETBRUSHORGEX: {
        const { sx, sy, x, y } = this.placement;
        return gdi('SetBrushOrgEx', hdc, Math.round(int(0) * sx + x), Math.round(int(1) * sy + y), 0) !== 0;
      }

      case EMR_SELECTOBJECT: return gdi('SelectObject', hdc, object(long(0))) !== 0;
      case EMR_SELECTPALETTE: return gdi('SelectPalette', hdc, object(long(0)), 1) !== 0;
      case EMR_DELETEOBJECT:
        if (!long(0) || long(0) >= objects) return false;
        gdi('DeleteObject', object(long(0)));
        memory.writeU32(table + long(0) * 4, 0);
        return true;
      case EMR_CREATEPEN: return keep(long(0), gdi('CreatePen', long(1), int(2), long(4)));
      case EMR_EXTCREATEPEN: return keep(long(0), withScratch(emu, 12, brush => {
        list(7, 3).forEach((value, i) => memory.writeU32(brush + i * 4, value >>> 0));
        return gdi('ExtCreatePen', long(5), long(6), brush, long(10), long(10) ? body + 44 : 0);
      }));
      case EMR_CREATEBRUSHINDIRECT: return keep(long(0), gdi('CreateBrushIndirect', body + 4));
      case EMR_CREATEDIBPATTERNBRUSHPT: return keep(long(0), this.withDib(record, long(2), long(3), long(4), long(5), (info, _bits, whole) => gdi('CreateDIBPatternBrushPt', whole ?? info, long(1))));
      case EMR_CREATEMONOBRUSH: return keep(long(0), this.withDib(record, long(2), long(3), long(4), long(5), (info, bits) => {
        const bitmap = this.mask(info, bits, long(1)), brush = gdi('CreatePatternBrush', bitmap);
        gdi('DeleteObject', bitmap);
        return brush;
      }));
      case EMR_EXTCREATEFONTINDIRECTW: return keep(long(0), gdi('CreateFontIndirectW', body + 4));
      case EMR_CREATEPALETTE: return keep(long(0), gdi('CreatePalette', body + 4));
      case EMR_SETPALETTEENTRIES: return gdi('SetPaletteEntries', object(long(0)), long(1), long(2), body + 12) !== 0;
      case EMR_RESIZEPALETTE: return gdi('ResizePalette', object(long(0)), long(1)) !== 0;

      case EMR_OFFSETCLIPRGN: { // logical units here, pixels below
        const scale = scaleOf(emu.getDC(hdc)!);
        return gdi('OffsetClipRgn', hdc, Math.round(int(0) * scale.x), Math.round(int(1) * scale.y)) !== 0;
      }
      case EMR_EXTSELECTCLIPRGN: return this.selectClip(body + 8, long(0), long(1));
      case EMR_PAINTRGN: case EMR_INVERTRGN: return this.withRegion(body + 20, long(4), region => gdi(type === EMR_PAINTRGN ? 'PaintRgn' : 'InvertRgn', hdc, region));
      case EMR_FILLRGN: return this.withRegion(body + 24, long(4), region => gdi('FillRgn', hdc, region, object(long(5))));
      case EMR_FRAMERGN: return this.withRegion(body + 32, long(4), region => gdi('FrameRgn', hdc, region, object(long(5)), int(6), int(7)));

      case EMR_EXTTEXTOUTA: case EMR_EXTTEXTOUTW: return this.text(record, body + 28, type === EMR_EXTTEXTOUTW);
      case EMR_POLYTEXTOUTA: case EMR_POLYTEXTOUTW:
        for (let i = 0; i < long(7); i++) if (!this.text(record, body + 32 + i * 40, type === EMR_POLYTEXTOUTW)) return false;
        return true;

      case EMR_BITBLT: case EMR_STRETCHBLT: {
        const [x, y, width, height] = list(4, 4), rop = long(8), [sw, sh] = type === EMR_BITBLT ? [width, height] : list(23, 2);
        if (!long(20)) return gdi('PatBlt', hdc, x, y, width, height, rop) !== 0;
        return this.withDib(record, long(19), long(20), long(21), long(22), (info, bits) =>
          this.picture(info, bits, long(18), [x, y, width, height], [int(9), int(10), sw, sh], rop)) !== 0;
      }
      case EMR_MASKBLT: {
        const [x, y, width, height] = list(4, 4);
        if (!long(20)) return gdi('PatBlt', hdc, x, y, width, height, long(8)) !== 0;
        return this.withSource(record, 18, source => this.withMask(record, 23, mask =>
          gdi('MaskBlt', hdc, x, y, width, height, source, int(9), int(10), mask, int(23), int(24), long(8)))) !== 0;
      }
      case EMR_PLGBLT: {
        const [sx, sy, sw, sh] = list(10, 4);
        return this.withSource(record, 21, source => this.withMask(record, 26, mask =>
          gdi('PlgBlt', hdc, body + 16, source, sx, sy, sw, sh, mask, int(26), int(27)))) !== 0;
      }
      case EMR_STRETCHDIBITS: return this.withDib(record, long(10), long(11), long(12), long(13), (info, bits) =>
        gdi('StretchDIBits', hdc, int(4), int(5), int(16), int(17), int(6), int(7), int(8), int(9), bits, info, long(14), long(15))) !== 0;
      case EMR_SETDIBITSTODEVICE: return this.withDib(record, long(10), long(11), long(12), long(13), (info, bits) => {
        const width = memory.readI32(info + 4), depth = memory.readU16(info + 14), line = ((width * depth + 31) >> 5) * 4;
        // Drawn at the scale of the metafile, unlike the function itself
        const { sx, sy } = this.placement;
        if (sx === 1 && sy === 1) return gdi('SetDIBitsToDevice', hdc, int(4), int(5), long(8), long(9), int(6), int(7), long(15), long(16), bits, info, long(14));
        return line > 0 ? gdi('StretchDIBits', hdc, int(4), int(5), int(8), int(9), int(6), int(7), int(8), int(9), bits - long(15) * line, info, long(14), 0) : 0;
      }) !== 0;
      default: return size >= RECORD_HEADER; // comments and what other devices need
    }
  }

  private transform(at: number): Transform {
    const number = new DataView(new ArrayBuffer(4));
    const [m11, , , m22, x, y] = [0, 1, 2, 3, 4, 5].map(i => { number.setUint32(0, this.emu.memory.readU32(at + i * 4)); return number.getFloat32(0); });
    return { sx: m11 || 1, sy: m22 || 1, x, y };
  }

  /** The header and the pixels of a DIB in a record; `whole` is given when they stand together */
  private withDib(record: number, info: number, infoSize: number, bits: number, _size: number, use: (info: number, bits: number, whole: number | null) => number): number {
    return infoSize ? use(record + info, record + bits, info + infoSize === bits ? record + info : null) : 0;
  }

  private mask(info: number, bits: number, usage: number): number {
    const { memory } = this.emu, width = memory.readI32(info + 4), height = Math.abs(memory.readI32(info + 8)), { gdi } = this;
    const bitmap = gdi('CreateBitmap', width, height, 1, 1, 0);
    gdi('SetDIBits', this.hdc, bitmap, 0, height, bits, info, usage);
    return bitmap;
  }

  /** A picture as a device context of its own; `at`: where the color, the usage and the place of it stand in the record */
  private withSource(record: number, at: number, use: (source: number) => number): number {
    const { emu: { memory }, gdi, hdc } = this, long = (i: number) => memory.readU32(record + RECORD_HEADER + (at + i) * 4);
    return this.withDib(record, long(1), long(2), long(3), long(4), (info, bits) => {
      const bitmap = gdi('CreateDIBitmap', hdc, info, CBM_INIT, bits, info, long(0)), source = gdi('CreateCompatibleDC', hdc), before = gdi('SelectObject', source, bitmap);
      const result = use(source);
      gdi('SelectObject', source, before);
      gdi('DeleteDC', source);
      gdi('DeleteObject', bitmap);
      return result;
    });
  }
  /** The mask of a picture, which follows its position there; 0 without one */
  private withMask(record: number, at: number, use: (mask: number) => number): number {
    const { emu: { memory }, gdi } = this, long = (i: number) => memory.readU32(record + RECORD_HEADER + (at + i) * 4);
    const mask = long(4) ? this.withDib(record, long(3), long(4), long(5), long(6), (info, bits) => this.mask(info, bits, long(2))) : 0, result = use(mask);
    if (mask) gdi('DeleteObject', mask);
    return result;
  }

  private picture(info: number, bits: number, usage: number, to: number[], [x, y, width, height]: number[], rop: number): number {
    const { memory } = this.emu, lines = memory.readU32(info) >= SIZEOF_BITMAPINFOHEADER ? Math.abs(memory.readI32(info + 8)) : memory.readU16(info + 6);
    return this.gdi('StretchDIBits', this.hdc, ...to, x, lines - y - height, width, height, bits, info, usage, rop);
  }

  private text(record: number, at: number, wide: boolean): boolean {
    const { emu: { memory }, gdi, hdc } = this, long = (i: number) => memory.readU32(at + i * 4), count = long(2), widths = long(9);
    const edges = [5, 6, 7, 8].map(i => memory.readI32(at + i * 4)), box = edges[2] > edges[0] && edges[3] > edges[1] ? at + 20 : 0;
    return gdi(`ExtTextOut${wide ? 'W' : 'A'}`, hdc, long(0), long(1), long(4), box, record + long(3), count, widths ? record + widths : 0) !== 0;
  }

  private withRegion(data: number, size: number, use: (region: number) => number): boolean {
    const region = this.gdi('ExtCreateRegion', 0, size, data);
    if (!region) return false;
    const result = use(region);
    this.gdi('DeleteObject', region);
    return result !== 0;
  }

  /** Clipping in pixels of the recording; what the device context was clipped to before stays in force */
  private selectClip(data: number, size: number, mode: number): boolean {
    const { emu, hdc, placement } = this, { memory } = emu, dc = emu.getDC(hdc);
    if (!dc || (!size && mode !== RGN_COPY)) return false;
    if (!size) return this.clipTo(this.clip);
    let shape: Shape = [];
    for (let i = 0, at = data + memory.readU32(data); i < memory.readU32(data + 8); i++, at += 16) {
      const [l, t, r, b] = [0, 4, 8, 12].map(offset => memory.readI32(at + offset)), { sx, sy, x, y } = placement;
      shape = combine(shape, boxShape(Math.round(l * sx + x), Math.round(t * sy + y), Math.round(r * sx + x), Math.round(b * sy + y)), (a, c) => a || c);
    }
    const wanted = mode === RGN_COPY ? shape : combineBy(mode, dc.clip ?? EVERYWHERE, shape);
    if (!wanted) return false;
    return this.clipTo(this.clip ? combine(wanted, this.clip, inBoth) : wanted);
  }
  private clipTo(shape: Shape | null): boolean {
    const region = shape ? this.emu.handles.alloc('region', { shape } satisfies RegionInfo) : 0;
    this.gdi('SelectClipRgn', this.hdc, region);
    if (region) this.gdi('DeleteObject', region);
    return true;
  }
}

/** Addresses of the records of a metafile, the header being the first */
export function enhancedRecords(emu: Emulator, { addr, size }: Metafile): number[] {
  const records: number[] = [];
  for (let at = addr; at + RECORD_HEADER <= addr + size;) {
    const length = emu.memory.readU32(at + 4);
    if (length < RECORD_HEADER || at + length > addr + size) break;
    records.push(at);
    if (emu.memory.readU32(at) === EMR_EOF) break;
    at += length;
  }
  return records;
}

/** From pixels of the recording to a box that is given in units of `mapping` */
export function placementIn(emu: Emulator, file: number, [left, top, right, bottom]: number[], mapping: Transform): Transform {
  const at = (offset: number) => emu.memory.readI32(file + offset);
  const [fl, ft, fr, fb] = [0, 4, 8, 12].map(offset => at(AT_FRAME + offset)), width = fr - fl || 1, height = fb - ft || 1;
  const perPixel = [0, 4].map(axis => at(AT_MILLIMETERS + axis) * PER_MILLIMETER / (at(AT_DEVICE + axis) || 1));
  const across = (right - left) / width, down = (bottom - top) / height;
  return chain({ sx: perPixel[0] * across, sy: perPixel[1] * down, x: left - fl * across, y: top - ft * down }, mapping);
}

/** Where logical coordinates of a device context are in its pixels */
export function mappingOf(dc: DCInfo): Transform {
  const { x: sx, y: sy } = scaleOf(dc);
  return { sx, sy, x: (dc.viewportOrgX ?? 0) - (dc.windowOrgX ?? 0) * sx, y: (dc.viewportOrgY ?? 0) - (dc.windowOrgY ?? 0) * sy };
}

/** Gives a device context the state that a metafile starts with; the returned function brings its own back */
export function freshState(emu: Emulator, hdc: number, table: number, objects: number): () => void {
  const gdi = (name: string, ...args: number[]) => emu.callApi(`GDI32.DLL:${name}`, ...args), { memory } = emu;
  const palette = gdi('GetCurrentObject', hdc, OBJ_PAL), level = gdi('SaveDC', hdc);
  for (const handle of [BLACK_PEN, WHITE_BRUSH, DEVICE_DEFAULT_FONT]) gdi('SelectObject', hdc, handle);
  for (const [name, value] of [
    ['SetBkColor', WHITE], ['SetTextColor', 0], ['SetROP2', R2_COPYPEN], ['SetPolyFillMode', ALTERNATE], ['SetStretchBltMode', BLACKONWHITE], ['SetBkMode', OPAQUE],
    ['SetTextAlign', 0], ['SetArcDirection', AD_COUNTERCLOCKWISE],
  ] as const) gdi(name, hdc, value);
  gdi('SetMiterLimit', hdc, MITER_LIMIT, 0);
  gdi('SetBrushOrgEx', hdc, 0, 0, 0);
  gdi('MoveToEx', hdc, 0, 0, 0);
  gdi('AbortPath', hdc);
  return () => {
    gdi('RestoreDC', hdc, level);
    gdi('SelectPalette', hdc, palette || DEFAULT_PALETTE, 1);
    for (let i = 1; i < objects; i++) {
      const handle = memory.readU32(table + i * 4);
      if (handle) gdi('DeleteObject', handle);
    }
  };
}

export const objectsOf = (emu: Emulator, file: number): number => emu.memory.readU16(file + AT_HANDLES);
