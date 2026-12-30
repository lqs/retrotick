import type { Emulator } from '../../emulator';

/** Bytes in front of the text that hold its length */
const PREFIX = 4;

/** A BSTR with these bytes, or with zeros when there are none */
export function allocBstrBytes(emu: Emulator, from: number, length: number): number {
  const block = emu.allocHeap(PREFIX + length + 2);
  if (!block) return 0;
  emu.memory.writeU32(block, length);
  if (from) emu.memory.copyFrom(block + PREFIX, emu.memory.slice(from, length).slice());
  else emu.memory.fill(block + PREFIX, length, 0);
  emu.memory.writeU16(block + PREFIX + length, 0);
  return block + PREFIX;
}

export function allocBstr(emu: Emulator, text: string): number {
  const bstr = allocBstrBytes(emu, 0, text.length * 2);
  if (bstr) emu.memory.writeUTF16String(bstr, text);
  return bstr;
}

export const bstrLength = (emu: Emulator, bstr: number): number => (bstr ? emu.memory.readU32(bstr - PREFIX) : 0);

export function readBstr(emu: Emulator, bstr: number): string {
  let text = '';
  for (let at = bstr, end = bstr + (bstrLength(emu, bstr) & ~1); at < end; at += 2) text += String.fromCharCode(emu.memory.readU16(at));
  return text;
}

export const freeBstr = (emu: Emulator, bstr: number): void => { if (bstr) emu.heapAllocSizes.delete(bstr - PREFIX); };
export const copyBstr = (emu: Emulator, bstr: number): number => (bstr ? allocBstrBytes(emu, bstr, bstrLength(emu, bstr)) : 0);

export function registerBstr(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu;
  const wideLength = (text: number) => memory.readUTF16String(text).length * 2;

  /** Put a new string in the place of another, from which it may be taken */
  const replace = (place: number, from: number, length: number): number => {
    const before = memory.readU32(place), bstr = allocBstrBytes(emu, from, length);
    if (!bstr) return 0;
    memory.writeU32(place, bstr);
    freeBstr(emu, before);
    return 1;
  };
  oleaut32.register('SysAllocString', 1, () => (emu.readArg(0) ? allocBstrBytes(emu, emu.readArg(0), wideLength(emu.readArg(0))) : 0));
  oleaut32.register('SysAllocStringLen', 2, () => allocBstrBytes(emu, emu.readArg(0), emu.readArg(1) * 2));
  oleaut32.register('SysAllocStringByteLen', 2, () => allocBstrBytes(emu, emu.readArg(0), emu.readArg(1)));
  oleaut32.register('SysReAllocString', 2, () => replace(emu.readArg(0), emu.readArg(1), emu.readArg(1) ? wideLength(emu.readArg(1)) : 0));
  oleaut32.register('SysReAllocStringLen', 3, () => replace(emu.readArg(0), emu.readArg(1), emu.readArg(2) * 2));
  oleaut32.register('SysFreeString', 1, () => { freeBstr(emu, emu.readArg(0)); return 0; });
  oleaut32.register('SysStringLen', 1, () => bstrLength(emu, emu.readArg(0)) >>> 1);
  oleaut32.register('SysStringByteLen', 1, () => bstrLength(emu, emu.readArg(0)));
}
