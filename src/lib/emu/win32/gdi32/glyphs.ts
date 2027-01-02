import type { Emulator } from '../../emulator';
import { decodeMBCS, encodingOfCodePage } from '../../memory';
import { applyFont, fontPixelSize, getTextMetrics, lineAscent } from '../../../gdi';
import { isSymbolFont, textInFont } from './symbol-fonts';
import { codePageOfCharset, getDCFont } from './_helpers';

const GDI_ERROR = 0xFFFFFFFF;
const GGO_METRICS = 0, GGO_BITMAP = 1;
/** Shades that the gray formats of GetGlyphOutline tell apart besides empty */
const GRAY_LEVELS: Record<number, number> = { 4: 4, 5: 16, 6: 64 }; // GGO_GRAY2_BITMAP, GGO_GRAY4_BITMAP, GGO_GRAY8_BITMAP
const GGO_OPTIONS = 0x80 | 0x100; // GGO_GLYPH_INDEX, GGO_UNHINTED
const HALF_COVERED = 128;
/** Part of a pixel at the left edge of a character that hinted fonts of Windows would not have */
const FAINT_EDGE = 0.3;
const SIZEOF_ABC = 12;
const OUTLINETEXTMETRICA_SIZE = 212;
const EM_SQUARE = 2048;
const FW_NORMAL = 400;
const TMPF_VARIABLE_VECTOR_TRUETYPE = 1 | 2 | 4;

/** Area that the ink of a character covers, seen from its origin on the baseline (y grows upwards) */
interface Ink { left: number; top: number; width: number; height: number; advance: number }

const floatBits = (value: number): number => new Uint32Array(Float32Array.of(value).buffer)[0];

function inkOf(ctx: OffscreenCanvasRenderingContext2D, char: string): Ink {
  const m = ctx.measureText(char), advance = Math.round(m.width);
  const left = Math.floor(FAINT_EDGE - (m.actualBoundingBoxLeft || 0)), right = Math.ceil(m.actualBoundingBoxRight || 0);
  const top = Math.ceil(m.actualBoundingBoxAscent || 0), bottom = Math.ceil(m.actualBoundingBoxDescent || 0);
  // A character without ink still has a box of one pixel
  return { left, top, width: Math.max(1, right - left), height: Math.max(1, top + bottom), advance };
}

/** Coverage of a character's pixels, 0 to 255 */
function rasterize(font: string, char: string, ink: Ink): Uint8Array {
  const ctx = new OffscreenCanvas(ink.width, ink.height).getContext('2d')!;
  ctx.font = font;
  ctx.fillText(char, -ink.left, ink.top);
  const { data } = ctx.getImageData(0, 0, ink.width, ink.height);
  return Uint8Array.from({ length: ink.width * ink.height }, (_, i) => data[i * 4 + 3]);
}

export function registerGlyphs(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');
  const { memory } = emu;
  let context: OffscreenCanvasRenderingContext2D | undefined;
  const measurer = (): OffscreenCanvasRenderingContext2D => (context ??= new OffscreenCanvas(1, 1).getContext('2d')!);

  const charOf = (hdc: number, code: number, wide: boolean): string => {
    const { faceName, charset } = getDCFont(emu, hdc);
    if (wide || isSymbolFont(faceName)) return textInFont(String.fromCharCode(code), faceName);
    const bytes = code > 0xFF ? [(code >> 8) & 0xFF, code & 0xFF] : [code];
    return decodeMBCS(Uint8Array.from(bytes), encodingOfCodePage(codePageOfCharset(charset)));
  };

  /** Call `store` with each character from the second argument to the third */
  const forEachChar = (wide: boolean, store: (ink: Ink, at: number) => void, size: number) => () => {
    const [hdc, first, last, buffer] = [0, 1, 2, 3].map(i => emu.readArg(i));
    if (!emu.getDC(hdc) || !buffer || last < first) return 0;
    applyFont(measurer(), getDCFont(emu, hdc));
    for (let code = first; code <= last; code++) store(inkOf(measurer(), charOf(hdc, code, wide)), buffer + (code - first) * size);
    return 1;
  };
  const abcOf = ({ left, width, advance }: Ink): number[] => [left, width, advance - left - width];
  const writeAbc = (ink: Ink, at: number): void => abcOf(ink).forEach((v, i) => memory.writeU32(at + i * 4, v >>> 0));
  const writeAbcFloat = (ink: Ink, at: number): void => abcOf(ink).forEach((v, i) => memory.writeU32(at + i * 4, floatBits(v)));
  const writeWidth = ({ advance }: Ink, at: number): void => memory.writeU32(at, advance);

  for (const [suffix, wide] of [['A', false], ['W', true]] as const) {
    gdi32.register(`GetCharABCWidths${suffix}`, 4, forEachChar(wide, writeAbc, SIZEOF_ABC));
    gdi32.register(`GetCharABCWidthsFloat${suffix}`, 4, forEachChar(wide, writeAbcFloat, SIZEOF_ABC));
    gdi32.register(`GetCharWidth${suffix}`, 4, forEachChar(wide, writeWidth, 4));
    gdi32.register(`GetCharWidth32${suffix}`, 4, forEachChar(wide, writeWidth, 4));

    // GetGlyphOutline(hdc, char, format, metrics, size, buffer, matrix); the matrix is taken to be the identity
    gdi32.register(`GetGlyphOutline${suffix}`, 7, () => {
      const [hdc, code, flags, metrics, size, buffer] = [0, 1, 2, 3, 4, 5].map(i => emu.readArg(i));
      const format = flags & ~GGO_OPTIONS, levels = GRAY_LEVELS[format];
      if (!emu.getDC(hdc) || !metrics || (format !== GGO_METRICS && format !== GGO_BITMAP && !levels)) return GDI_ERROR;
      const chosen = getDCFont(emu, hdc), font = applyFont(measurer(), chosen), char = charOf(hdc, code, wide), ink = inkOf(measurer(), char);
      // Programs give a glyph the room that GetTextMetrics promises: nothing may stand out above
      const excess = ink.top - lineAscent(chosen, chosen.height < 0 ? Math.round(fontPixelSize(chosen) * 1.2) : fontPixelSize(chosen));
      if (excess > 0) { ink.top -= excess; ink.height = Math.max(1, ink.height - excess); }
      [ink.width, ink.height, ink.left, ink.top].forEach((v, i) => memory.writeU32(metrics + i * 4, v >>> 0));
      memory.writeU16(metrics + 16, ink.advance);
      memory.writeU16(metrics + 18, 0);
      if (format === GGO_METRICS || !measurer().measureText(char).actualBoundingBoxRight) return 0;
      // Rows are filled up to 32 bits
      const pitch = levels ? (ink.width + 3) & ~3 : ((ink.width + 31) >> 5) * 4, needed = pitch * ink.height;
      if (!buffer || !size) return needed;
      if (size < needed) return GDI_ERROR;
      const coverage = rasterize(font, char, ink), bytes = new Uint8Array(needed);
      for (let y = 0; y < ink.height; y++) {
        for (let x = 0; x < ink.width; x++) {
          const covered = coverage[y * ink.width + x];
          if (levels) bytes[y * pitch + x] = Math.round((covered * levels) / 255);
          else if (covered >= HALF_COVERED) bytes[y * pitch + (x >> 3)] |= 0x80 >> (x & 7);
        }
      }
      memory.copyFrom(buffer, bytes);
      return needed;
    });
  }

  gdi32.register('GetOutlineTextMetricsA', 3, () => {
    const [hdc, size, address] = [0, 1, 2].map(i => emu.readArg(i));
    if (!emu.getDC(hdc)) return 0;
    if (!address) return OUTLINETEXTMETRICA_SIZE;
    const font = getDCFont(emu, hdc), tm = getTextMetrics(measurer(), font), em = fontPixelSize(font);
    const bytes = new Uint8Array(OUTLINETEXTMETRICA_SIZE), view = new DataView(bytes.buffer);
    [OUTLINETEXTMETRICA_SIZE, tm.height, tm.ascent, tm.descent, tm.internalLeading, tm.externalLeading, tm.aveCharWidth, tm.maxCharWidth, font.weight ?? FW_NORMAL]
      .forEach((v, i) => view.setInt32(i * 4, v, true));
    bytes.set([0x20, 0xFF, 0x1F, 0x20, Number(font.italic), Number(font.underline), Number(font.strikeout), TMPF_VARIABLE_VECTOR_TRUETYPE, font.charset ?? 0], 48);
    // otmEMSquare, otmAscent, otmDescent, otmLineGap, otmsCapEmHeight, otmsXHeight
    [EM_SQUARE, tm.ascent, -tm.descent, 0, Math.round(em * 0.7), Math.round(em * 0.5)].forEach((v, i) => view.setInt32(92 + i * 4, v, true));
    [0, tm.ascent, tm.maxCharWidth, -tm.descent, tm.ascent, -tm.descent].forEach((v, i) => view.setInt32(116 + i * 4, v, true));
    memory.copyFrom(address, bytes.subarray(0, size));
    return Math.min(size, OUTLINETEXTMETRICA_SIZE);
  });
}
