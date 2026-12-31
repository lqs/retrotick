import type { Emulator, Win16Module } from '../emulator';
import { narrowHandle, wideHandle, type Scratch } from './shared';

// GDI functions with structures that have another layout in 16 bits. GDI32 does the work.

const SIZEOF_LOGFONT = 50, SIZEOF_TEXTMETRIC = 31, SIZEOF_ABC_32 = 12, SIZEOF_ABC = 6;
const LF_FACE = 18, LF_FACE_32 = 28, LF_FACESIZE = 32, LF_FLAGS_32 = 20, LF_FLAGS = 10, NUMBER_OF_FLAGS = 8;
const SIZEOF_BITMAP_32 = 24, SIZEOF_LOGPEN_32 = 16, SIZEOF_LOGBRUSH_32 = 12, SIZEOF_LOGFONT_32 = 60;

export function registerGdiStructures(emu: Emulator, gdi: Win16Module, scratch: Scratch): void {
  const { memory } = emu;
  const call = (name: string, ...args: number[]): number => emu.callApi(`GDI32.DLL:${name}`, ...args);

  gdi.register('CreateBitmapIndirect', 4, () => { // BITMAP: type, width, height, bytes per line, planes, bits per pixel, bits
    const at = emu.readArg16DWord(0);
    return at ? call('CreateBitmap', memory.readU16(at + 2), memory.readU16(at + 4), memory.readU8(at + 8), memory.readU8(at + 9), memory.readU32(at + 10)) : 0;
  }, 49);
  gdi.register('CreateBrushIndirect', 4, () => { // LOGBRUSH: style, color, hatch
    const from = emu.readArg16DWord(0), at = scratch.get();
    if (!from) return 0;
    [memory.readU16(from), memory.readU32(from + 2), memory.readU16(from + 6)].forEach((value, i) => memory.writeU32(at + i * 4, value));
    return call('CreateBrushIndirect', at);
  }, 50);
  gdi.register('CreatePenIndirect', 4, () => { // LOGPEN: style, width as a POINT, color
    const at = emu.readArg16DWord(0);
    return at ? call('CreatePen', memory.readU16(at), memory.readI16(at + 2), memory.readU32(at + 6)) : 0;
  }, 62);
  gdi.register('CreateFontIndirect', 4, () => { // LOGFONT: five numbers, eight flags, name
    const at = emu.readArg16DWord(0);
    if (!at) return 0;
    const numbers = [0, 2, 4, 6, 8].map(offset => memory.readI16(at + offset));
    const flags = Array.from({ length: NUMBER_OF_FLAGS }, (_, i) => memory.readU8(at + LF_FLAGS + i));
    return call('CreateFontA', ...numbers, ...flags, at + LF_FACE);
  }, 57);
  gdi.register('CreateDIBPatternBrush', 4, () => { // (packed DIB in global memory, use of the color table)
    const [handle, usage] = emu.readPascalArgs16([2, 2]);
    return call('CreateDIBPatternBrush', emu.cpu.segBase(handle), usage);
  }, 445);

  /** The description of an object as GDI32 gives it, in its 16-bit form */
  const describe = (handle: number): Uint8Array => {
    const at = scratch.get(), size = call('GetObjectA', handle, SIZEOF_LOGFONT_32, at);
    const words = (...values: number[]) => values.flatMap(value => [value & 0xFF, (value >> 8) & 0xFF]);
    const read = (i: number) => memory.readI32(at + i * 4);
    switch (size) {
      case SIZEOF_BITMAP_32: {
        const [depth, line] = [memory.readU16(at + 18), read(3)];
        return Uint8Array.from([...words(0, read(1), read(2), line), 1, depth, ...words(0, 0)]);
      }
      case SIZEOF_LOGPEN_32: return Uint8Array.from(words(read(0), read(1), 0, read(3), read(3) >>> 16));
      case SIZEOF_LOGBRUSH_32: return Uint8Array.from(words(read(0), read(1), read(1) >>> 16, read(2)));
      case SIZEOF_LOGFONT_32: {
        const out = new Uint8Array(SIZEOF_LOGFONT);
        out.set(words(...[0, 1, 2, 3, 4].map(read)));
        out.set(memory.slice(at + LF_FLAGS_32, NUMBER_OF_FLAGS), LF_FLAGS);
        out.set(memory.slice(at + LF_FACE_32, LF_FACESIZE), LF_FACE);
        return out;
      }
      default: return memory.slice(at, size).slice(); // number of colors of a palette
    }
  };
  gdi.register('GetObject', 8, () => { // (object, size, buffer)
    const [handle, room, buffer] = emu.readPascalArgs16([2, 2, 4]), described = describe(wideHandle(handle));
    if (!buffer) return described.length;
    const part = described.subarray(0, room);
    memory.copyFrom(buffer, part);
    return part.length;
  }, 82);

  gdi.register('GetTextMetrics', 6, () => {
    const [hdc, to] = emu.readPascalArgs16([2, 4]), at = scratch.get();
    if (!to || !call('GetTextMetricsA', hdc, at)) return 0;
    const out = new Uint8Array(SIZEOF_TEXTMETRIC), view = new DataView(out.buffer), NUMBERS_FIRST = 8;
    for (let i = 0; i < NUMBERS_FIRST; i++) view.setInt16(i * 2, memory.readI32(at + i * 4), true); // height to weight
    out.set(memory.slice(at + 48, 3), 16); // italic, underlined, struck out
    out.set(memory.slice(at + 44, 4), 19); // first, last, default and break character
    out.set(memory.slice(at + 51, 2), 23); // pitch and family, character set
    for (let i = 0; i < 3; i++) view.setInt16(25 + i * 2, memory.readI32(at + 32 + i * 4), true); // overhang and aspect
    memory.copyFrom(to, out);
    return 1;
  }, 93);

  const forCharacters = (name: string, wideSize: number, size: number) => () => { // (hdc, first, last, buffer)
    const [hdc, first, last, buffer] = emu.readPascalArgs16([2, 2, 2, 4]), count = last - first + 1;
    if (!buffer || count <= 0) return 0;
    const at = scratch.get(count * wideSize), result = call(name, hdc, first, last, at);
    for (let i = 0; i < count * size / 2; i++) memory.writeU16(buffer + i * 2, memory.readI32(at + i * 4) & 0xFFFF);
    return result;
  };
  gdi.register('GetCharABCWidths', 10, forCharacters('GetCharABCWidthsA', SIZEOF_ABC_32, SIZEOF_ABC), 307);
  gdi.register('GetCharWidth', 10, forCharacters('GetCharWidthA', 4, 2), 350);

  gdi.register('ExtTextOut', 22, () => { // (hdc, x, y, options, rectangle, text, count, distances)
    const [hdc, x, y, options, rect, text, count, distances] = emu.readPascalArgs16([2, 2, 2, 2, 4, 4, 2, 4]);
    const RECT_NUMBERS = 4, at = scratch.get((RECT_NUMBERS + count) * 4), distancesAt = at + RECT_NUMBERS * 4;
    if (rect) for (let i = 0; i < RECT_NUMBERS; i++) memory.writeU32(at + i * 4, memory.readI16(rect + i * 2) >>> 0);
    if (distances) for (let i = 0; i < count; i++) memory.writeU32(distancesAt + i * 4, memory.readI16(distances + i * 2) >>> 0);
    return call('ExtTextOutA', hdc, x << 16 >> 16, y << 16 >> 16, options, rect && at, text, count, distances && distancesAt);
  }, 351);

  const readPolygons = (points: number, counts: number, polygons: number): [points: number, counts: number] => {
    const sizes = Array.from({ length: polygons }, (_, i) => memory.readU16(counts + i * 2)), total = sizes.reduce((sum, size) => sum + size, 0);
    const at = scratch.get(polygons * 4 + total * 8), pointsAt = at + polygons * 4;
    sizes.forEach((size, i) => memory.writeU32(at + i * 4, size));
    for (let i = 0; i < total * 2; i++) memory.writeU32(pointsAt + i * 4, memory.readI16(points + i * 2) >>> 0);
    return [pointsAt, at];
  };
  gdi.register('PolyPolygon', 12, () => {
    const [hdc, points, counts, polygons] = emu.readPascalArgs16([2, 4, 4, 2]);
    return call('PolyPolygon', hdc, ...readPolygons(points, counts, polygons), polygons);
  }, 450);
  gdi.register('CreatePolyPolygonRgn', 12, () => {
    const [points, counts, polygons, mode] = emu.readPascalArgs16([4, 4, 2, 2]);
    return narrowHandle(call('CreatePolyPolygonRgn', ...readPolygons(points, counts, polygons), polygons, mode));
  }, 451);
}
