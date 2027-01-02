import type { Emulator } from '../../emulator';
import type { FontChoice } from '../../common-dialogs';
import { dialogStrings } from '../../../dialog-strings';
import { fontsToEnumerate } from '../gdi32/font-enum';
import { isSymbolFont } from '../gdi32/symbol-fonts';
import { CDERR_INITIALIZATION, CDERR_STRUCTSIZE, CFERR_MAXLESSTHANMIN, CFERR_NOFONTS, dialogError, helpSender } from './common';

const CF_BOTH = 3, CF_SHOWHELP = 4, CF_INITTOLOGFONTSTRUCT = 0x40, CF_USESTYLE = 0x80, CF_EFFECTS = 0x100, CF_SCRIPTSONLY = 0x400;
const CF_LIMITSIZE = 0x2000, CF_FIXEDPITCHONLY = 0x4000, CF_NOFACESEL = 0x80000, CF_NOSTYLESEL = 0x100000, CF_NOSIZESEL = 0x200000;
const CF_SELECTSCRIPT = 0x400000, CF_NOSCRIPTSEL = 0x800000;
const SCREEN_FONTTYPE = 0x2000, BOLD_FONTTYPE = 0x100, ITALIC_FONTTYPE = 0x200, REGULAR_FONTTYPE = 0x400;
const FW_NORMAL = 400, FW_BOLD = 700, FW_SEMIBOLD = 600, LF_FACESIZE = 32, DEFAULT_PITCH_FAMILY = 0;
const DEFAULT_SIZE = 10, POINTS_PER_INCH = 72, DPI = 96, DEFAULT_CHARSET = 1, SYMBOL_CHARSET = 2;
/** A font of 12 pixels has characters of 10 */
const CELL_TO_CHARACTER = 1.2;

const SCRIPTS: [charset: number, name: string][] = [
  [0, 'Western'], [0xEE, 'Central European'], [0xCC, 'Cyrillic'], [0xA1, 'Greek'], [0xA2, 'Turkish'], [0xBA, 'Baltic'],
  [0x80, 'Japanese'], [0x86, 'CHINESE_GB2312'], [0x88, 'CHINESE_BIG5'], [0x81, 'Hangul'], [SYMBOL_CHARSET, 'Symbol'],
];

/** Where the members of CHOOSEFONT and LOGFONT are */
const PLACES = {
  win32: {
    size: 60, logFont: 12, points: 16, flags: 20, color: 24, style: 44, type: 48, least: 52, most: 56,
    font: { height: 0, width: 4, escapement: 8, orientation: 12, weight: 16, italic: 20, face: 28 },
  },
  win16: {
    size: 46, logFont: 8, points: 12, flags: 14, color: 18, style: 36, type: 40, least: 42, most: 44,
    font: { height: 0, width: 2, escapement: 4, orientation: 6, weight: 8, italic: 10, face: 18 },
  },
};

/** Show the dialog for a CHOOSEFONT structure */
export function chooseFont(emu: Emulator, at: number, kind: 'A' | 'W' | 'win16', raw = at): number | undefined {
  const { memory } = emu, is16Bit = kind === 'win16', wide = kind === 'W', places = is16Bit ? PLACES.win16 : PLACES.win32;
  if (!at) return dialogError(emu, CDERR_INITIALIZATION);
  if (memory.readU32(at) !== places.size) return dialogError(emu, CDERR_STRUCTSIZE);
  dialogError(emu, 0);
  const number = (from: number) => (is16Bit ? memory.readI16(from) : memory.readI32(from));
  const put = (to: number, value: number) => { if (is16Bit) memory.writeU16(to, value & 0xFFFF); else memory.writeU32(to, value >>> 0); };
  const pointer = (from: number) => { const value = memory.readU32(from); return is16Bit ? emu.resolveFarPtr(value) : value; };
  const read = (from: number) => (wide ? memory.readUTF16String(from) : memory.readCString(from));
  const write = (to: number, text: string) => { if (wide) memory.writeUTF16String(to, text); else memory.writeCString(to, text); };

  const flags = memory.readU32(at + places.flags), logFont = pointer(at + places.logFont), styleAt = pointer(at + places.style), { font } = places;
  const limits: [number, number] | null = flags & CF_LIMITSIZE ? [number(at + places.least), number(at + places.most)] : null;
  if (limits && limits[1] < limits[0]) return dialogError(emu, CFERR_MAXLESSTHANMIN);
  if (!(flags & CF_BOTH)) return dialogError(emu, CFERR_NOFONTS);
  const charsetAt = font.italic + 3, given = logFont && flags & CF_INITTOLOGFONTSTRUCT, wantedScript = given ? memory.readU8(logFont + charsetAt) : DEFAULT_CHARSET;
  const faces = new Map(fontsToEnumerate(emu, '').map(family => [family.face, { ...family, charset: isSymbolFont(family.face) ? SYMBOL_CHARSET : family.charset }]));
  const families = [...faces.values()].sort((a, b) => a.face.localeCompare(b.face)).filter(family => (!(flags & CF_FIXEDPITCHONLY) || family.fixed)
    && (!(flags & CF_SCRIPTSONLY) || family.charset !== SYMBOL_CHARSET) && (!(flags & CF_SELECTSCRIPT) || wantedScript === DEFAULT_CHARSET || family.charset === 0 || family.charset === wantedScript));
  if (!families.length) return dialogError(emu, CFERR_NOFONTS);

  const strings = dialogStrings(), styles = [strings.regular, strings.italic, strings.bold, strings.boldItalic];
  const height = given ? number(logFont + font.height) : 0;
  const initial: FontChoice = {
    face: given ? read(logFont + font.face) : families[0].face,
    bold: !!given && number(logFont + font.weight) >= FW_SEMIBOLD, italic: !!given && !!memory.readU8(logFont + font.italic),
    size: !height ? DEFAULT_SIZE : Math.round((height < 0 ? -height : height / CELL_TO_CHARACTER) * POINTS_PER_INCH / DPI),
    underline: !!given && !!memory.readU8(logFont + font.italic + 1), strikeout: !!given && !!memory.readU8(logFont + font.italic + 2),
    color: flags & CF_EFFECTS ? memory.readU32(at + places.color) & 0xFFFFFF : 0, charset: wantedScript,
  };
  if (flags & CF_USESTYLE && styleAt) {
    const style = styles.findIndex(name => name.toLowerCase() === read(styleAt).toLowerCase());
    if (style >= 0) Object.assign(initial, { italic: !!(style & 1), bold: !!(style & 2) });
  }

  // Something like it is shown when the font of the program is not there
  if (!families.some(({ face }) => face.toLowerCase() === initial.face.toLowerCase())) {
    const like = families.find(({ charset }) => charset === initial.charset) ?? families[0];
    families.push({ ...like, face: initial.face });
    families.sort((a, b) => a.face.localeCompare(b.face));
  }

  const store = (chosen: FontChoice): void => {
    if (logFont) {
      put(logFont + font.height, -Math.round(chosen.size * DPI / POINTS_PER_INCH));
      for (const member of [font.width, font.escapement, font.orientation]) put(logFont + member, 0);
      put(logFont + font.weight, chosen.bold ? FW_BOLD : FW_NORMAL);
      const pitch = families.find(({ face }) => face === chosen.face)?.pitch.font ?? DEFAULT_PITCH_FAMILY;
      // italic, underline, strikeout, character set, precision of output and clipping, quality, pitch and family
      memory.copyFrom(logFont + font.italic, Uint8Array.of(chosen.italic ? 0xFF : 0, chosen.underline ? 1 : 0, chosen.strikeout ? 1 : 0, chosen.charset, 3, 2, 1, pitch));
      write(logFont + font.face, chosen.face.slice(0, LF_FACESIZE - 1));
    }
    put(at + places.points, chosen.size * 10);
    if (flags & CF_EFFECTS) memory.writeU32(at + places.color, chosen.color);
    if (flags & CF_USESTYLE && styleAt) write(styleAt, styles[(chosen.bold ? 2 : 0) + (chosen.italic ? 1 : 0)]);
    const type = (chosen.bold ? BOLD_FONTTYPE : 0) | (chosen.italic ? ITALIC_FONTTYPE : 0);
    memory.writeU16(at + places.type, SCREEN_FONTTYPE | (type || REGULAR_FONTTYPE));
  };

  if (!emu.onShowCommonDialog) return 0;
  const owner = is16Bit ? memory.readU16(at + 4) : memory.readU32(at + 4), complete = emu.suspendCall(true);
  emu.onShowCommonDialog({
    type: 'font', families, initial, limits, effects: !!(flags & CF_EFFECTS),
    noFace: !!(flags & CF_NOFACESEL), noStyle: !!(flags & CF_NOSTYLESEL), noSize: !!(flags & CF_NOSIZESEL),
    scripts: SCRIPTS.map(([charset, name]) => ({ charset, name })), canChooseScript: !(flags & (CF_NOSCRIPTSEL | CF_SELECTSCRIPT)),
    onHelp: flags & CF_SHOWHELP ? helpSender(emu, owner, raw) : undefined,
    onResult: chosen => complete(() => {
      if (!chosen) return 0;
      store(chosen);
      return 1;
    }),
  });
  return undefined;
}
