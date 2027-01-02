import type { Emulator } from '../../emulator';
import { buildCharacterMap, CMAP_TAG } from './font-data';
import { charsetOfCodePage } from './_helpers';
import { systemCodePage } from '../kernel32/locale-info';
import { addedFamilies } from './font-resource';

// EnumFonts, EnumFontFamilies and EnumFontFamiliesEx. All three report the same
// structures: those of the older calls are prefixes of the newer ones.

export const TRUETYPE_FONTTYPE = 4;
const GDI_ERROR = 0xFFFFFFFF;
const FW_NORMAL = 400;
const FF_ROMAN = 0x10, FF_SWISS = 0x20, FF_MODERN = 0x30;
const TMPF_VARIABLE = 0x01, TMPF_VECTOR = 0x02, TMPF_TRUETYPE = 0x04;
const VARIABLE_PITCH = 2, FIXED_PITCH = 1;

const FONTS = [
  { face: 'Arial', family: FF_SWISS, fixed: false },
  { face: 'Courier New', family: FF_MODERN, fixed: true },
  { face: 'Microsoft Sans Serif', family: FF_SWISS, fixed: false },
  { face: 'Tahoma', family: FF_SWISS, fixed: false },
  { face: 'Times New Roman', family: FF_ROMAN, fixed: false },
];

/** Fonts that the East Asian versions of Windows have besides, by code page */
const EAST_ASIAN_FONTS: Record<number, [serif: string, sans: string]> = {
  932: ['ＭＳ 明朝', 'ＭＳ ゴシック'], 936: ['宋体', '黑体'], 949: ['바탕', '굴림'], 950: ['細明體', '微軟正黑體'],
};

const DEFAULT_CHARSET = 1, LF_CHARSET = 23;
/** What the font dialog calls the characters of a charset */
const SCRIPTS: Record<number, string> = {
  0: 'Western', 238: 'Central European', 204: 'Cyrillic', 161: 'Greek', 162: 'Turkish', 177: 'Hebrew', 178: 'Arabic', 186: 'Baltic', 163: 'Vietnamese',
  128: 'Japanese', 134: 'CHINESE_GB2312', 129: 'Hangul', 136: 'CHINESE_BIG5',
};
/** Charsets that the western fonts hold */
const WESTERN_CHARSETS = [0, 177, 178, 161, 162, 186, 238, 204, 163];

const LF_FACE_OFFSET = 28;
const LF_FACESIZE = 32, LF_FULLFACESIZE = 64;
/** Characters in the strings of ENUMLOGFONTEX */
const ENUM_STRINGS = LF_FACESIZE + LF_FULLFACESIZE + LF_FACESIZE + LF_FACESIZE;
const NEWTEXTMETRICEX_SIZE = 100;

const HEIGHT = 16, ASCENT = 13, AVERAGE_WIDTH = 7, MAX_WIDTH = 14, DPI = 96;

/** All fonts, or those of one name; `pitch` as LOGFONT and TEXTMETRIC have it */
export function fontsToEnumerate(emu: Emulator, wanted: string) {
  const codePage = systemCodePage(emu), [serif, sans] = EAST_ASIAN_FONTS[codePage] ?? [], charset = charsetOfCodePage(codePage);
  const eastAsian = (serif ? [serif, sans] : []).map(face => ({ face, family: FF_MODERN, fixed: true, charset }));
  const others = [...FONTS, ...addedFamilies(emu).map(face => ({ face, family: FF_SWISS, fixed: false }))].map(font => ({ ...font, charset: 0 }));
  return [...eastAsian, ...others].filter(({ face }) => !wanted || face.toLowerCase() === wanted.toLowerCase()).map(font => ({
    ...font,
    pitch: {
      font: font.family | (font.fixed ? FIXED_PITCH : VARIABLE_PITCH),
      metric: font.family | TMPF_VECTOR | TMPF_TRUETYPE | (font.fixed ? 0 : TMPF_VARIABLE),
    },
  }));
}

export function registerFontEnum(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  let buffer = 0; // rewritten for every font, as nothing on the heap is ever freed

  /** `charsets` chooses those to report of a font; without it, every font is reported once */
  const enumerate = (wide: boolean, wanted: string, callback: number, lParam: number, charsets?: (own: number[]) => number[]): number => {
    const mem = emu.memory;
    const charSize = wide ? 2 : 1;
    const logFontSize = LF_FACE_OFFSET + ENUM_STRINGS * charSize;
    const logFont = buffer ||= emu.allocHeap(LF_FACE_OFFSET + ENUM_STRINGS * 2 + NEWTEXTMETRICEX_SIZE);
    const metric = logFont + logFontSize;
    let result = 1;
    const fonts = fontsToEnumerate(emu, wanted).flatMap(font =>
      (charsets?.(font.charset ? [font.charset, 0] : WESTERN_CHARSETS) ?? [font.charset]).map(charset => ({ ...font, charset })));
    for (const { face, fixed, pitch, charset } of fonts) {
      mem.fill(logFont, logFontSize + NEWTEXTMETRICEX_SIZE, 0);
      mem.writeU32(logFont, HEIGHT);
      mem.writeU32(logFont + 4, AVERAGE_WIDTH);
      mem.writeU32(logFont + 16, FW_NORMAL);
      mem.writeU8(logFont + LF_CHARSET, charset);
      mem.writeU8(logFont + 27, pitch.font);
      let at = logFont + LF_FACE_OFFSET;
      for (const [text, size] of [[face, LF_FACESIZE], [face, LF_FULLFACESIZE], ['Regular', LF_FACESIZE], [SCRIPTS[charset] ?? '', LF_FACESIZE]] as const) {
        if (wide) mem.writeUTF16String(at, text); else mem.writeCString(at, text);
        at += size * charSize;
      }
      mem.writeU32(metric, HEIGHT);
      mem.writeU32(metric + 4, ASCENT);
      mem.writeU32(metric + 8, HEIGHT - ASCENT);
      mem.writeU32(metric + 20, AVERAGE_WIDTH);
      mem.writeU32(metric + 24, fixed ? AVERAGE_WIDTH : MAX_WIDTH);
      mem.writeU32(metric + 28, FW_NORMAL);
      mem.writeU32(metric + 36, DPI);
      mem.writeU32(metric + 40, DPI);
      const chars = [0x20, 0xFF, 0x3F, 0x20]; // first, last, default, break
      chars.forEach((ch, i) => wide ? mem.writeU16(metric + 44 + i * 2, ch) : mem.writeU8(metric + 44 + i, ch));
      mem.writeU8(metric + 44 + chars.length * charSize + 3, pitch.metric);
      mem.writeU8(metric + 44 + chars.length * charSize + 4, charset);
      result = emu.callWndProc(callback, logFont, metric, TRUETYPE_FONTTYPE, lParam) ?? 0;
      if (result === 0) break;
    }
    return result;
  };

  // GetFontData(hdc, dwTable, dwOffset, lpvBuffer, cbData)
  gdi32.register('GetFontData', 5, () => {
    if (emu.readArg(1) !== CMAP_TAG) return GDI_ERROR;
    const data = buildCharacterMap().subarray(emu.readArg(2));
    const buffer = emu.readArg(3);
    if (!buffer) return data.length;
    const part = data.subarray(0, emu.readArg(4));
    emu.memory.copyFrom(buffer, part);
    return part.length;
  });

  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    const read = (addr: number) => !addr ? '' : wide ? emu.memory.readUTF16String(addr) : emu.memory.readCString(addr);
    const byName = () => enumerate(wide, read(emu.readArg(1)), emu.readArg(2), emu.readArg(3));
    gdi32.register(`EnumFonts${suffix}`, 4, byName);
    gdi32.register(`EnumFontFamilies${suffix}`, 4, byName);
    gdi32.register(`EnumFontFamiliesEx${suffix}`, 5, () => {
      const logFont = emu.readArg(1), charset = logFont ? emu.memory.readU8(logFont + LF_CHARSET) : DEFAULT_CHARSET;
      return enumerate(wide, read(logFont && logFont + LF_FACE_OFFSET), emu.readArg(2), emu.readArg(3),
        own => (charset === DEFAULT_CHARSET ? own : own.filter(each => each === charset)));
    });
  }
}
