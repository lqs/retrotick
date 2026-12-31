import type { Emulator } from './emulator';
import type { LoadedNE, NEResourceEntry } from './ne-loader';
import { decodeMBCS } from './memory';

// Resources of a 16-bit program and its libraries

const RT_STRING = 6, STRINGS_PER_BLOCK = 16;

/** Handle of a library, as LibMain gets it: its data segment, or the first segment it has */
export const libraryHandle = (library: LoadedNE): number => library.dataSegSelector || library.segments[0]?.selector || 0;

export interface FoundResource {
  entry: NEResourceEntry;
  file: ArrayBuffer;
  /** Path of the module */
  path: string;
}

/** A resource of the module `instance`. When it is not there, that of the program or of any library is taken. */
export function findNEResource(emu: Emulator, instance: number, matches: (entry: NEResourceEntry) => boolean): FoundResource | null {
  if (!emu.ne) return null;
  const libraries = emu.neDllResources, own = libraries.find(library => library.instance === instance);
  const program = { resources: emu.ne.resources, arrayBuffer: emu.arrayBuffer, path: emu.exePath };
  for (const { resources, arrayBuffer, path } of own ? [own, program, ...libraries] : [program, ...libraries]) {
    const entry = resources.find(matches);
    if (entry) return { entry, file: arrayBuffer, path };
  }
  return null;
}

/** Such a resource by its name: a far pointer to text, where `#12` is a number too, or the number itself */
export function findNamedResource(emu: Emulator, instance: number, type: number, name: number): FoundResource | null {
  const text = name >>> 16 ? emu.memory.readCString(name).toUpperCase() : `#${name}`, number = /^#\d+$/.test(text) ? Number(text.slice(1)) : 0;
  return findNEResource(emu, instance, entry => entry.typeID === type && (number ? entry.id === number : entry.name?.toUpperCase() === text));
}

export function loadNEString(emu: Emulator, instance: number, id: number): string {
  const block = Math.floor(id / STRINGS_PER_BLOCK) + 1;
  const found = findNEResource(emu, instance, entry => entry.typeID === RT_STRING && entry.id === block);
  if (!found) return '';
  const data = new Uint8Array(found.file, found.entry.fileOffset, found.entry.length);
  let at = 0;
  for (let i = id % STRINGS_PER_BLOCK; i > 0 && at < data.length; i--) at += 1 + data[at];
  return at < data.length ? decodeMBCS(data.subarray(at + 1, at + 1 + data[at])) : '';
}
