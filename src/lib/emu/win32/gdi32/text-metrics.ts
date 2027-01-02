import type { Emulator } from '../../emulator';
import { getTextMetrics, lineAscent } from '../../../gdi';
import { charsetOfCodePage, getDCFont } from './_helpers';
import { getAnsiCodePage } from '../../memory';
import { cellHeight } from './text-out';

const DPI = 96;
const FF_ROMAN = 0x10, FF_SWISS = 0x20, FF_MODERN = 0x30;
const TMPF_VARIABLE = 1, TMPF_VECTOR = 2, TMPF_TRUETYPE = 4;
const FIRST_CHAR = 0x20, LAST_CHAR = 0xFF, DEFAULT_CHAR = 0x3F, BREAK_CHAR = 0x20;
const SIZEOF_TEXTMETRICA = 53, SIZEOF_TEXTMETRICW = 57, NUMBERS = 11, SIZEOF_OUTLINETEXTMETRICW = 212;

const SIZEOF_FONTSIGNATURE = 24, BASIC_LATIN = 1, LATIN_1 = 2;
const TCI_SRCCHARSET = 1, TCI_SRCCODEPAGE = 2, TCI_SRCFONTSIG = 3;
/** Charset, code page, and bit of the code page in a font signature */
const CHARSETS: [number, number, number][] = [
  [0, 1252, 0], [238, 1250, 1], [204, 1251, 2], [161, 1253, 3], [162, 1254, 4], [177, 1255, 5], [178, 1256, 6], [186, 1257, 7], [163, 1258, 8],
  [222, 874, 16], [128, 932, 17], [134, 936, 18], [129, 949, 19], [136, 950, 20], [130, 1361, 21], [2, 42, 31],
];

/** Whether all characters of a font are equally wide, and the kind of its strokes */
export function pitchAndFamily(faceName: string): number {
  if (/courier|fixedsys|terminal|consol|system fixed|nsimsun|新宋体|mincho$|gothic$|batangche/i.test(faceName)) return FF_MODERN | TMPF_VECTOR | TMPF_TRUETYPE;
  const serif = /times|roman|serif$|garamond|bookman|schoolbook|palatino|cambria|georgia|antiqua|宋|仿|simsun|mincho|batang|mingliu/i.test(faceName) && !/sans/i.test(faceName);
  return (serif ? FF_ROMAN : FF_SWISS) | TMPF_VARIABLE | TMPF_VECTOR | TMPF_TRUETYPE;
}

export function registerTextMetrics(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { memory } = emu;

  /** TEXTMETRIC of the font selected into a DC */
  const measure = (hdc: number, wide: boolean): Uint8Array | null => {
    const dc = emu.getDC(hdc);
    if (!dc) return null;
    const font = getDCFont(emu, hdc), height = cellHeight(emu, hdc), ascent = lineAscent(font, height), widths = getTextMetrics(dc.ctx, font);
    const internal = font.height < 0 ? Math.max(0, height + font.height) : 0;
    const bytes = new Uint8Array(wide ? SIZEOF_TEXTMETRICW : SIZEOF_TEXTMETRICA), view = new DataView(bytes.buffer);
    [height, ascent, height - ascent, internal, 0, widths.aveCharWidth, widths.maxCharWidth, font.weight, 0, DPI, DPI].forEach((value, i) => view.setInt32(i * 4, value, true));
    const chars = [FIRST_CHAR, LAST_CHAR, DEFAULT_CHAR, BREAK_CHAR];
    chars.forEach((char, i) => (wide ? view.setUint16(NUMBERS * 4 + i * 2, char, true) : view.setUint8(NUMBERS * 4 + i, char)));
    bytes.set([font.italic, font.underline, font.strikeout].map(Number), NUMBERS * 4 + chars.length * (wide ? 2 : 1));
    bytes[bytes.length - 2] = pitchAndFamily(font.faceName);
    bytes[bytes.length - 1] = font.charset ?? charsetOfCodePage(getAnsiCodePage());
    return bytes;
  };
  const getMetrics = (wide: boolean) => () => { // (hdc, result)
    const metrics = emu.readArg(1) ? measure(emu.readArg(0), wide) : null;
    if (metrics) memory.copyFrom(emu.readArg(1), metrics);
    return metrics ? 1 : 0;
  };
  gdi32.register('GetTextMetricsA', 2, getMetrics(false));
  gdi32.register('GetTextMetricsW', 2, getMetrics(true));

  const charset = (hdc: number): number => measure(hdc, false)?.[SIZEOF_TEXTMETRICA - 1] ?? 0;
  gdi32.register('GetTextCharset', 1, () => charset(emu.readArg(0)));
  gdi32.register('GetTextCharsetInfo', 3, () => { // (hdc, signature, flags): the Unicode ranges and code pages of the font
    const at = emu.readArg(1), own = charset(emu.readArg(0)), codePage = CHARSETS.find(([number]) => number === own);
    if (at) {
      memory.fill(at, SIZEOF_FONTSIGNATURE, 0);
      memory.writeU32(at, BASIC_LATIN | LATIN_1);
      memory.writeU32(at + SIZEOF_FONTSIGNATURE - 8, (1 | (codePage ? 1 << codePage[2] : 0)) >>> 0);
    }
    return own;
  });
  gdi32.register('TranslateCharsetInfo', 3, () => { // (source, result, kind): CHARSETINFO is the charset, the code page and a signature
    const [source, at, kind] = [emu.readArg(0), emu.readArg(1), emu.readArg(2)];
    const wanted = kind === TCI_SRCFONTSIG ? Math.log2(memory.readU32(source + 16) & -memory.readU32(source + 16)) : source;
    const found = CHARSETS.find(entry => entry[kind === TCI_SRCCHARSET ? 0 : kind === TCI_SRCCODEPAGE ? 1 : 2] === wanted);
    if (!found || !at) return 0;
    memory.fill(at, 8 + SIZEOF_FONTSIGNATURE, 0);
    memory.writeU32(at, found[0]);
    memory.writeU32(at + 4, found[1]);
    memory.writeU32(at + SIZEOF_FONTSIGNATURE, (1 << found[2]) >>> 0);
    return 1;
  });

  gdi32.register('GetOutlineTextMetricsW', 3, () => { // (hdc, size, result): the size, then a TEXTMETRICW
    const size = emu.readArg(1), result = emu.readArg(2), metrics = measure(emu.readArg(0), true);
    if (!size || !result) return SIZEOF_OUTLINETEXTMETRICW;
    if (!metrics) return 0;
    const bytes = new Uint8Array(SIZEOF_OUTLINETEXTMETRICW);
    new DataView(bytes.buffer).setUint32(0, SIZEOF_OUTLINETEXTMETRICW, true);
    bytes.set(metrics, 4);
    memory.copyFrom(result, bytes.subarray(0, size));
    return SIZEOF_OUTLINETEXTMETRICW;
  });
}
