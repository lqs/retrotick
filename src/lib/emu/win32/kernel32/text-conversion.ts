import type { Emulator } from '../../emulator';
import { decodeMBCS, encodeMBCS, encodingOfCodePage, getAnsiEncoding } from '../../memory';
import { ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_PARAMETER } from '../types';

const CP_ACP = 0, CP_THREAD_ACP = 3, CP_UTF8 = 65001;
const QUESTION_MARK = 0x3F;

/** Conversion between Unicode and code pages */
export function registerTextConversion(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL'), { memory } = emu;

  const encodingOf = (codePage: number): string =>
    (codePage === CP_ACP || codePage === CP_THREAD_ACP ? undefined : encodingOfCodePage(codePage)) ?? getAnsiEncoding();

  const fail = (error: number): number => { emu.lastError = error; return 0; };

  /** The length given, or with -1 up to and with the terminating null */
  const lengthOf = (given: number, unitAt: (index: number) => number): number => {
    if (given >= 0) return given;
    let length = 0;
    while (unitAt(length) !== 0) length++;
    return length + 1;
  };

  // MultiByteToWideChar(codePage, flags, source, sourceLength, dest, destLength)
  kernel32.register('MultiByteToWideChar', 6, () => {
    const codePage = emu.readArg(0), source = emu.readArg(2), dest = emu.readArg(4), room = emu.readArg(5);
    if (!source || !emu.readArg(3)) return fail(ERROR_INVALID_PARAMETER);
    const length = lengthOf(emu.readArg(3) | 0, i => memory.readU8(source + i));
    const bytes = memory.slice(source, length);
    const text = codePage === CP_UTF8 ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) : decodeMBCS(bytes, encodingOf(codePage));
    if (!room) return text.length;
    for (let i = 0; i < Math.min(text.length, room); i++) memory.writeU16(dest + i * 2, text.charCodeAt(i));
    return text.length > room ? fail(ERROR_INSUFFICIENT_BUFFER) : text.length;
  });

  // WideCharToMultiByte(codePage, flags, source, sourceLength, dest, destLength, defaultChar, usedDefault)
  kernel32.register('WideCharToMultiByte', 8, () => {
    const codePage = emu.readArg(0), source = emu.readArg(2), dest = emu.readArg(4), room = emu.readArg(5);
    const defaultChar = emu.readArg(6), usedDefault = emu.readArg(7);
    if (!source || !emu.readArg(3)) return fail(ERROR_INVALID_PARAMETER);
    const length = lengthOf(emu.readArg(3) | 0, i => memory.readU16(source + i * 2));
    let text = '';
    for (let i = 0; i < length; i++) text += String.fromCharCode(memory.readU16(source + i * 2));
    const encoding = encodingOf(codePage);
    const bytes = codePage === CP_UTF8 ? new TextEncoder().encode(text)
      : encodeMBCS(text, encoding, defaultChar ? memory.readU8(defaultChar) : QUESTION_MARK);
    if (usedDefault) memory.writeU32(usedDefault, codePage !== CP_UTF8 && decodeMBCS(bytes, encoding) !== text ? 1 : 0);
    if (!room) return bytes.length;
    memory.copyFrom(dest, bytes.subarray(0, room));
    return bytes.length > room ? fail(ERROR_INSUFFICIENT_BUFFER) : bytes.length;
  });
}
