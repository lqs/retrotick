import type { PEInfo } from '../pe/types';
import { loadPixelFonts } from '../gdi';
import { extractStrings } from '../pe/extract-string';
import { encodingOfTexts } from './text-encoding';
import { getAnsiCodePage, getAnsiEncoding, guessEncodingFromBytes, setAnsiCodePage, setAnsiCodePageFromCP, setAnsiEncoding } from './memory';

const WINDOWS_1252 = 1252, LATIN_ENCODING = 'windows-1252';
const SCANNED_BYTES = 0x10000;
const IMAGE_SCN_MEM_EXECUTE = 0x20000000;

const languagesOf = (peInfo: PEInfo) => (peInfo.resources ?? []).flatMap(r => r.entries.flatMap(e => e.languages));

/** The code page that text in the string tables needs, or null when any will do */
function encodingOfText(text: string): string | null {
  if (/[\u3040-\u30FF]/.test(text)) return 'shift-jis';
  if (/[\uAC00-\uD7A3]/.test(text)) return 'euc-kr';
  if (/[\u4E00-\u9FFF]/.test(text)) return 'gbk';
  return null;
}

/** Set the ANSI code page a program was written for: from its resources' code pages or languages, else from its data */
export function detectCodePage(peInfo: PEInfo, arrayBuffer: ArrayBuffer): void {
  if (!peInfo.resources) return;
  const languages = languagesOf(peInfo);
  const explicit = languages.find(l => l.codePage && l.codePage !== WINDOWS_1252);
  if (explicit) return setAnsiCodePageFromCP(explicit.codePage!);
  const language = languages.find(l => l.languageId);
  if (language) return setAnsiCodePage(language.languageId);

  if (peInfo.neEncoding && peInfo.neEncoding !== LATIN_ENCODING) return setAnsiEncoding(peInfo.neEncoding); // named in the version resource

  const data = new Uint8Array(arrayBuffer);
  for (const { pointerToRawData: start, sizeOfRawData: size } of peInfo.sections ?? []) {
    if (!start || size <= 0) continue;
    const encoding = guessEncodingFromBytes(data.subarray(start, start + Math.min(size, SCANNED_BYTES)));
    if (encoding) return setAnsiEncoding(encoding);
  }
}

/** Pictures among the resources, and machine code, can look like text */
function encodingOfData(peInfo: PEInfo, arrayBuffer: ArrayBuffer): string | null {
  const data = new Uint8Array(arrayBuffer);
  for (const { name, characteristics, pointerToRawData: start, sizeOfRawData: size } of peInfo.sections ?? []) {
    const encoding = characteristics & IMAGE_SCN_MEM_EXECUTE || name === '.rsrc' ? null : encodingOfTexts(data.subarray(start, start + size));
    if (encoding) return encoding;
  }
  return null;
}

/** Translated programs often keep their texts in a DLL while the program itself is still marked as English */
export function detectCodePageOfDll(peInfo: PEInfo, arrayBuffer: ArrayBuffer): void {
  if (getAnsiEncoding() !== LATIN_ENCODING || !peInfo.resources) return;
  const languages = new Set(languagesOf(peInfo).map(language => language.languageId));
  if (languages.size === 1) setAnsiCodePage([...languages][0]);
  if (getAnsiEncoding() === LATIN_ENCODING) {
    const encoding = encodingOfText(extractStrings(peInfo, arrayBuffer).map(s => s.string).join('')) ?? encodingOfData(peInfo, arrayBuffer);
    if (!encoding) return;
    setAnsiEncoding(encoding);
  }
  void loadPixelFonts(getAnsiCodePage());
}
