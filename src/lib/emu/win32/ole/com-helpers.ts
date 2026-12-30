import type { Emulator } from '../../emulator';
import { E_NOINTERFACE, IID_IUNKNOWN, S_OK, SIZEOF_GUID } from './constants';

/** 100 ns units between 1601 and 1970 */
const FILETIME_UNIX_EPOCH = 116444736000000000n;
export const fileTimeNow = (): bigint => BigInt(Date.now()) * 10000n + FILETIME_UNIX_EPOCH;

export function readGuid(emu: Emulator, at: number): string {
  const hex = (value: number, digits: number) => value.toString(16).padStart(digits, '0');
  const rest = Array.from({ length: 8 }, (_, i) => hex(emu.memory.readU8(at + 8 + i), 2)).join('');
  return `${hex(emu.memory.readU32(at), 8)}-${hex(emu.memory.readU16(at + 4), 4)}-${hex(emu.memory.readU16(at + 6), 4)}-${rest.slice(0, 4)}-${rest.slice(4)}`;
}

/** Bytes of a GUID written as text, with or without braces */
export function parseGuid(text: string): Uint8Array | null {
  const match = /^\{?([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\}?$/i.exec(text.trim());
  if (!match) return null;
  const bytes = new Uint8Array(SIZEOF_GUID), view = new DataView(bytes.buffer);
  view.setUint32(0, parseInt(match[1], 16), true);
  view.setUint16(4, parseInt(match[2], 16), true);
  view.setUint16(6, parseInt(match[3], 16), true);
  (match[4] + match[5]).match(/../g)!.forEach((pair, i) => { bytes[8 + i] = parseInt(pair, 16); });
  return bytes;
}

/** Memory that the caller frees with CoTaskMemFree */
export function allocWideString(emu: Emulator, text: string): number {
  const at = emu.allocHeap((text.length + 1) * 2);
  emu.memory.writeUTF16String(at, text);
  return at;
}

export function writeU64(emu: Emulator, at: number, value: bigint | number): void {
  const big = BigInt(value);
  emu.memory.writeU32(at, Number(big & 0xFFFFFFFFn));
  emu.memory.writeU32(at + 4, Number((big >> 32n) & 0xFFFFFFFFn));
}

export interface Counted { references: number }

/** The three methods of IUnknown for an object with a single interface */
export function unknownMethods<T extends Counted>(emu: Emulator, iids: string[], get: () => T, released: (object: T, address: number) => void) {
  return {
    0: () => {
      const result = emu.readArg(2), known = [IID_IUNKNOWN, ...iids].includes(readGuid(emu, emu.readArg(1)));
      emu.memory.writeU32(result, known ? emu.readArg(0) : 0);
      if (known) get().references++;
      return known ? S_OK : E_NOINTERFACE;
    },
    1: () => ++get().references,
    2: () => {
      const object = get(), address = emu.readArg(0);
      if (!object) return 0;
      if (--object.references === 0) released(object, address);
      return Math.max(0, object.references);
    },
  };
}
