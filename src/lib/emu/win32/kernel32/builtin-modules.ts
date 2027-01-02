import type { Emulator } from '../../emulator';
import { noteLibrary } from '../../window-canvas';

const HEADER_SIZE = 0x1000, ALIGNMENT = 0x10000;
const NT_HEADERS = 0x80, IMAGE_FILE_MACHINE_I386 = 0x14C, IMAGE_FILE_EXECUTABLE_DLL = 0x2102, OPTIONAL_HEADER_MAGIC = 0x10B, OPTIONAL_HEADER_SIZE = 0xE0;

/** Handles of the system DLLs that the emulator implements, for each running program */
const modules = new WeakMap<Emulator, Map<string, number>>();

/** Address that stands for a DLL without a file: nothing is there except the headers of an image */
export function builtinModule(emu: Emulator, name: string): number {
  let known = modules.get(emu);
  if (!known) modules.set(emu, known = new Map());
  let base = known.get(name);
  if (base) return base;
  noteLibrary(emu, name);
  base = (emu.allocVirtual(0, ALIGNMENT * 2) + ALIGNMENT - 1 & ~(ALIGNMENT - 1)) >>> 0;
  const header = new DataView(new ArrayBuffer(HEADER_SIZE)), optional = NT_HEADERS + 24;
  header.setUint16(0, 0x5A4D, true); // MZ
  header.setUint32(0x3C, NT_HEADERS, true);
  header.setUint32(NT_HEADERS, 0x4550, true); // PE
  header.setUint16(NT_HEADERS + 4, IMAGE_FILE_MACHINE_I386, true);
  header.setUint16(NT_HEADERS + 20, OPTIONAL_HEADER_SIZE, true);
  header.setUint16(NT_HEADERS + 22, IMAGE_FILE_EXECUTABLE_DLL, true);
  header.setUint16(optional, OPTIONAL_HEADER_MAGIC, true);
  header.setUint32(optional + 28, base, true); // ImageBase
  header.setUint32(optional + 56, HEADER_SIZE, true); // SizeOfImage
  header.setUint32(optional + 60, HEADER_SIZE, true); // SizeOfHeaders
  emu.memory.copyFrom(base, new Uint8Array(header.buffer));
  known.set(name, base);
  return base;
}

/** Name of the DLL that a handle from `builtinModule` stands for */
export function builtinModuleName(emu: Emulator, handle: number): string | null {
  for (const [name, base] of modules.get(emu) ?? []) if (base === handle) return name;
  return null;
}
