import type { Emulator } from '../emulator';

const IS_TEXT_UNICODE_ASCII16 = 0x0001;
const IS_TEXT_UNICODE_STATISTICS = 0x0002;
const IS_TEXT_UNICODE_CONTROLS = 0x0004;
const IS_TEXT_UNICODE_SIGNATURE = 0x0008;
const IS_TEXT_UNICODE_REVERSE_ASCII16 = 0x0010;
const IS_TEXT_UNICODE_REVERSE_STATISTICS = 0x0020;
const IS_TEXT_UNICODE_REVERSE_CONTROLS = 0x0040;
const IS_TEXT_UNICODE_REVERSE_SIGNATURE = 0x0080;
const IS_TEXT_UNICODE_ILLEGAL_CHARS = 0x0100;
const IS_TEXT_UNICODE_ODD_LENGTH = 0x0200;
const IS_TEXT_UNICODE_NULL_BYTES = 0x1000;
const IS_TEXT_UNICODE_UNICODE_MASK = 0x000F;
const IS_TEXT_UNICODE_REVERSE_MASK = 0x00F0;
const IS_TEXT_UNICODE_NOT_UNICODE_MASK = 0x0F00;
const IS_TEXT_UNICODE_NOT_ASCII_MASK = 0xF000;

const BOM = 0xFEFF, REVERSE_BOM = 0xFFFE;
const CONTROLS = new Set([0x0D, 0x0A, 0x09, 0x20, 0x3000]);
const REVERSE_CONTROLS = new Set([0x0D00, 0x0A00, 0x0900]);
const MAX_CHARS = 256;

/** Results of all the tests on a text, taken as UTF-16 */
function examine(chars: number[], odd: boolean): number {
  let flags = odd ? IS_TEXT_UNICODE_ODD_LENGTH : 0;
  if (chars[0] === BOM) flags |= IS_TEXT_UNICODE_SIGNATURE;
  if (chars[0] === REVERSE_BOM) flags |= IS_TEXT_UNICODE_REVERSE_SIGNATURE;
  const latin = chars.filter(c => c && c < 0x100).length;
  const reverseLatin = chars.filter(c => c && !(c & 0xFF)).length;
  if (latin === chars.length) flags |= IS_TEXT_UNICODE_ASCII16;
  if (reverseLatin === chars.length) flags |= IS_TEXT_UNICODE_REVERSE_ASCII16;
  if (latin > chars.length / 2) flags |= IS_TEXT_UNICODE_STATISTICS;
  if (reverseLatin > chars.length / 2) flags |= IS_TEXT_UNICODE_REVERSE_STATISTICS;
  if (chars.some(c => CONTROLS.has(c))) flags |= IS_TEXT_UNICODE_CONTROLS;
  if (chars.some(c => REVERSE_CONTROLS.has(c))) flags |= IS_TEXT_UNICODE_REVERSE_CONTROLS;
  if (chars.some((c, i) => c === 0xFFFF || (i > 0 && c === REVERSE_BOM))) flags |= IS_TEXT_UNICODE_ILLEGAL_CHARS;
  if (chars.some(c => !(c & 0xFF) || !(c >> 8))) flags |= IS_TEXT_UNICODE_NULL_BYTES;
  return flags;
}

export function registerTextUnicode(emu: Emulator): void {
  // IsTextUnicode(lpv, iSize, lpiResult): lpiResult selects the tests and receives those that hold
  emu.registerDll('ADVAPI32.DLL').register('IsTextUnicode', 3, () => {
    const text = emu.readArg(0);
    const size = emu.readArg(1) | 0;
    const result = emu.readArg(2);
    if (!text || size < 2) {
      if (result) emu.memory.writeU32(result, 0);
      return 0;
    }
    const chars = Array.from({ length: Math.min(size >> 1, MAX_CHARS) }, (_, i) => emu.memory.readU16(text + i * 2));
    let flags = examine(chars, (size & 1) !== 0);
    if (result) {
      flags &= emu.memory.readU32(result);
      emu.memory.writeU32(result, flags);
    }
    if (flags & IS_TEXT_UNICODE_SIGNATURE) return 1;
    if (flags & (IS_TEXT_UNICODE_REVERSE_MASK | IS_TEXT_UNICODE_NOT_UNICODE_MASK)) return 0;
    return flags & (IS_TEXT_UNICODE_UNICODE_MASK | IS_TEXT_UNICODE_NOT_ASCII_MASK) ? 1 : 0;
  });
}
