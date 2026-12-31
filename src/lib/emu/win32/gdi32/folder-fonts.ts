import type { Emulator } from '../../emulator';
import { addFontData, readFontFile } from './font-resource';

const FONT_FILE = /^(?:fonts\\)?[^\\]+\.(?:ttf|otf)$/i;
const SAMPLE = 'mmmmmmmmmmlliWQ@&019';
const GENERIC = ['monospace', 'serif'];

/** Whether the browser has a font: then text is as wide with either font to fall back to */
function isPresent(family: string): boolean {
  const ctx = new OffscreenCanvas(1, 1).getContext('2d')!;
  const width = (families: string): number => { ctx.font = `72px ${families}`; return ctx.measureText(SAMPLE).width; };
  return GENERIC.some(generic => width(`"${family}", ${generic}`) !== width(generic));
}

/**
 * Setup programs put the fonts of a program into the Windows folder. A program that was copied here without its setup
 * still has them in its own folder, or in `fonts` there: those that the browser does not have are added.
 */
export async function addFolderFonts(emu: Emulator): Promise<void> {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return;
  const folder = emu.exePath.slice(0, emu.exePath.lastIndexOf('\\') + 1).toUpperCase();
  const paths = emu.fs.virtualFiles.map(file => emu.fs.resolvePath(`D:\\${file.name.replace(/\//g, '\\')}`))
    .filter(path => path.toUpperCase().startsWith(folder) && FONT_FILE.test(path.slice(folder.length)));
  const files = await Promise.all(paths.map(async path => {
    const file = emu.fs.findFile(path, emu.additionalFiles);
    const data = file && await emu.fs.fetchFileData(file, emu.additionalFiles, path);
    const font = data && readFontFile(data);
    return font ? { data, font } : null;
  }));
  // All are looked for before the first is added, or the bold face of a family would seem to be there already
  const missing = files.filter(file => file && !isPresent(file.font.family));
  await Promise.all(missing.map(file => addFontData(file!.data, file!.font)
    .catch(e => console.warn(`Failed to load the font ${file!.font.family}:`, e))));
}
