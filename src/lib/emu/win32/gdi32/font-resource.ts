import type { Emulator } from '../../emulator';
import { setFaceMetrics } from '../../../gdi';

const TRUETYPE_VERSIONS = new Set([0x00010000, 0x74727565, 0x4F54544F]); // 1.0, 'true', 'OTTO'
const NAME_TAG = 0x6E616D65, HEAD_TAG = 0x68656164, OS2_TAG = 0x4F532F32, HHEA_TAG = 0x68686561;
const NAME_FAMILY = 1, PLATFORM_MACINTOSH = 1, ENGLISH = 0x409;
const WEIGHT_CLASS = 4, SELECTION = 62, SELECTION_ITALIC = 1; // in the OS/2 table
const DEFAULT_WEIGHT = 400;
const TABLE_RECORDS = 12, SIZEOF_TABLE_RECORD = 16, NAME_RECORDS = 6, SIZEOF_NAME_RECORD = 12;

interface AddedFont { family: string; face: FontFace; count: number }

/** Fonts that a program has added, by the path of their file */
const addedFonts = new WeakMap<Emulator, Map<string, AddedFont>>();
const fontsOf = (emu: Emulator): Map<string, AddedFont> => {
  let fonts = addedFonts.get(emu);
  if (!fonts) addedFonts.set(emu, fonts = new Map());
  return fonts;
};
export const addedFamilies = (emu: Emulator): string[] => [...new Set([...fontsOf(emu).values()].map(font => font.family))];

export interface FontFile { family: string; ascent: number; descent: number; weight: number; italic: boolean }

/** What a TrueType or OpenType file says about its font, or null if it is something else */
export function readFontFile(data: ArrayBuffer): FontFile | null {
  try {
    const view = new DataView(data);
    if (!TRUETYPE_VERSIONS.has(view.getUint32(0))) return null;
    const tables = new Map<number, number>();
    for (let i = 0; i < view.getUint16(4); i++) {
      const record = TABLE_RECORDS + i * SIZEOF_TABLE_RECORD;
      tables.set(view.getUint32(record), view.getUint32(record + 8));
    }
    const names = tables.get(NAME_TAG), head = tables.get(HEAD_TAG), os2 = tables.get(OS2_TAG), hhea = tables.get(HHEA_TAG);
    const family = names && familyOf(view, names);
    if (!family || !head) return null;
    const unitsPerEm = view.getUint16(head + 18);
    // Windows takes usWinAscent and usWinDescent
    const [ascent, descent] = os2 ? [view.getUint16(os2 + 74), view.getUint16(os2 + 76)] : hhea ? [view.getInt16(hhea + 4), -view.getInt16(hhea + 6)] : [0, 0];
    if (ascent + descent <= 0) return null;
    const weight = os2 ? view.getUint16(os2 + WEIGHT_CLASS) : DEFAULT_WEIGHT;
    return {
      family, ascent: ascent / unitsPerEm, descent: descent / unitsPerEm,
      weight: weight >= 1 && weight <= 1000 ? weight : DEFAULT_WEIGHT,
      italic: !!os2 && (view.getUint16(os2 + SELECTION) & SELECTION_ITALIC) !== 0,
    };
  } catch {
    return null; // cut off
  }
}

function familyOf(view: DataView, table: number): string {
  const strings = table + view.getUint16(table + 4), found: { text: string; rank: number }[] = [];
  for (let i = 0; i < view.getUint16(table + 2); i++) {
    const at = table + NAME_RECORDS + i * SIZEOF_NAME_RECORD;
    const [platform, , language, name, length, offset] = [0, 2, 4, 6, 8, 10].map(field => view.getUint16(at + field));
    if (name !== NAME_FAMILY) continue;
    const text = new TextDecoder(platform === PLATFORM_MACINTOSH ? 'macintosh' : 'utf-16be').decode(new Uint8Array(view.buffer, strings + offset, length));
    found.push({ text, rank: platform === PLATFORM_MACINTOSH ? 2 : language === ENGLISH ? 0 : 1 });
  }
  return found.sort((a, b) => a.rank - b.rank)[0]?.text ?? '';
}

export async function addFontData(data: ArrayBuffer, font: FontFile): Promise<FontFace> {
  const face = await new FontFace(font.family, data, { weight: String(font.weight), style: font.italic ? 'italic' : 'normal' }).load();
  document.fonts.add(face);
  setFaceMetrics(font.family, font);
  return face;
}

async function loadFont(emu: Emulator, path: string): Promise<AddedFont | null> {
  const file = emu.fs.findFile(path, emu.additionalFiles);
  const data = file && await emu.fs.fetchFileData(file, emu.additionalFiles, path);
  const font = data && readFontFile(data);
  if (!font) return null;
  return { family: font.family, face: await addFontData(data, font), count: 1 };
}

export function registerFontResource(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  for (const [suffix, wide] of [['A', false], ['W', true]] as const) {
    const pathOf = (): string => {
      const name = emu.readArg(0);
      return name ? emu.fs.resolvePath(wide ? emu.memory.readUTF16String(name) : emu.memory.readCString(name)).toLowerCase() : '';
    };
    const add = (): number | undefined => {
      const path = pathOf(), fonts = fontsOf(emu), known = fonts.get(path);
      if (known) { known.count++; return 1; }
      if (!path || typeof FontFace === 'undefined' || typeof document === 'undefined') return 0;
      let added = 0;
      const resume = emu.parkThen(() => added, emu._currentThunkStackBytes);
      if (!resume) return 0;
      loadFont(emu, path).then(font => {
        if (font) { fonts.set(path, font); added = 1; }
      }).catch(e => console.warn(`[AddFontResource] ${path}:`, e)).finally(resume);
      return undefined;
    };
    const remove = (): number => {
      const path = pathOf(), fonts = fontsOf(emu), font = fonts.get(path);
      if (!font) return 0;
      if (--font.count === 0) { fonts.delete(path); document.fonts.delete(font.face); }
      return 1;
    };
    gdi32.register(`AddFontResource${suffix}`, 1, add);
    gdi32.register(`AddFontResourceEx${suffix}`, 3, add);
    gdi32.register(`RemoveFontResource${suffix}`, 1, remove);
    gdi32.register(`RemoveFontResourceEx${suffix}`, 3, remove);
  }
}
