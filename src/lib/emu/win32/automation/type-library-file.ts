import { parsePE } from '../../../pe';
import { rvaToFileOffset } from '../../../pe/read';
import { decodeMBCS } from '../../memory';

const MSFT = 0x5446534D, SLTG = 0x47544C53, SLTG_LIBRARY = 0x51CC, NO_TEXT = 0xFFFF;
const LATIN = new TextDecoder('windows-1252');

// Places in the header of the newer format
const HEADER_SIZE = 0x54, HAS_HELP_DLL = 0x100, SEGMENT_SIZE = 16, SEGMENTS = 15;
const GUIDS = 5, NAMES = 7, STRINGS = 8;
const AT_GUID = 8, AT_LCID = 12, AT_SYSTEM = 0x14, AT_VERSION = 0x18, AT_FLAGS = 0x1C, AT_TYPES = 0x20, AT_DESCRIPTION = 0x24, AT_HELP_CONTEXT = 0x2C, AT_NAME = 0x38, AT_HELP_FILE = 0x3C;

export interface TypeSummary { kind: number; guid: Uint8Array }
/** What a type library says about itself; the types are not decoded further */
export interface TypeLibraryInfo {
  guid: Uint8Array; lcid: number; system: number; major: number; minor: number; flags: number;
  name: string; description: string; helpFile: string; helpContext: number; types: TypeSummary[];
}

/** The library itself, or the one in the resources of a DLL or EXE: the first, or that with the given number */
function libraryData(file: Uint8Array, resource: number | null): Uint8Array | null {
  const magic = new DataView(file.buffer, file.byteOffset, file.length).getUint32(0, true);
  if (magic === MSFT || magic === SLTG) return file;
  if ((magic & 0xFFFF) !== 0x5A4D) return null;
  const buffer = file.slice().buffer, pe = parsePE(buffer);
  const all = pe.resources?.find(type => type.typeName?.toUpperCase() === 'TYPELIB')?.entries;
  const found = (resource === null ? all?.[0] : all?.find(({ id }) => id === resource))?.languages[0];
  return found && !pe.isNE ? file.subarray(rvaToFileOffset(found.dataRva, pe.sections)).subarray(0, found.dataSize) : null;
}

/** The older format: blocks in a chain, of which the last describes the library */
function readChained(data: Uint8Array, view: DataView): TypeLibraryInfo | null {
  const HEADER = 0x24, ENTRY = 8, MAGIC = 13, INDEX = 11, PADDING = 9, UNKNOWN_WORDS = 0x40, NAME_TABLE = 0x216;
  const word = (at: number) => view.getUint16(at, true), long = (at: number) => view.getUint32(at, true);
  const count = word(4);
  let start = HEADER + (count - 1) * ENTRY + MAGIC + (count - 2) * INDEX + PADDING;
  for (let entry = word(10), steps = 0; steps < count; steps++) {
    const at = HEADER + (entry - 1) * ENTRY;
    entry = word(at + 6);
    if (!entry) break;
    start += long(at);
  }
  if (word(start) !== SLTG_LIBRARY) return null;
  let at = start + 6;
  const text = (): string => {
    const length = word(at);
    at += 2;
    if (length === NO_TEXT) return '';
    at += length;
    return decodeMBCS(data.subarray(at - length, at)).replace(/\0.*$/s, '');
  };
  text();
  const description = text(), helpFile = text();
  const info: TypeLibraryInfo = {
    description, helpFile, helpContext: long(at), system: word(at + 4), lcid: word(at + 6), flags: word(at + 12),
    major: word(at + 14), minor: word(at + 16), guid: data.slice(at + 18, at + 34), name: '', types: [],
  };
  at += 34 + UNKNOWN_WORDS;
  const types = word(at);
  at += 2;
  for (let i = 0; i < types; i++) {
    text();
    text();
    at += 6 + word(at + 4) + 8;
    info.types.push({ guid: data.slice(at, at + 16), kind: word(at + 16) });
    at += 18;
  }
  // The library's own name comes first in the table of names, behind the size of the table and its links
  const names = LATIN.decode(data.subarray(start + long(at) + NAME_TABLE - 16));
  info.name = /\xFF\xFF\x01.{4}.{8}([^\0]+)\0/s.exec(names.replace(/[\u0080-\uFFFF]/g, char => (char === '\u00FF' ? char : '?')))?.[1] ?? '';
  return info;
}

/** The newer format: a header, a table of types and a directory of segments */
function readSegmented(data: Uint8Array, view: DataView): TypeLibraryInfo {
  const TYPE_SIZE = 0x64, TYPE_GUID = 0x2C;
  const long = (at: number) => view.getInt32(at, true), count = long(AT_TYPES);
  const segments = HEADER_SIZE + (long(AT_SYSTEM) & HAS_HELP_DLL ? 4 : 0) + count * 4, segment = (index: number) => long(segments + index * SEGMENT_SIZE);
  const guid = (offset: number) => (offset < 0 ? new Uint8Array(16) : data.slice(segment(GUIDS) + offset, segment(GUIDS) + offset + 16));
  const text = (offset: number) => {
    const at = segment(STRINGS) + offset;
    return offset < 0 ? '' : decodeMBCS(data.subarray(at + 2, at + 2 + view.getUint16(at, true)));
  };
  const name = segment(NAMES) + long(AT_NAME);
  return {
    guid: guid(long(AT_GUID)), lcid: long(AT_LCID), system: long(AT_SYSTEM) & 15, flags: long(AT_FLAGS) & 0xFFFF,
    major: view.getUint16(AT_VERSION, true), minor: view.getUint16(AT_VERSION + 2, true),
    name: LATIN.decode(data.subarray(name + 12, name + 12 + (long(name + 8) & 0xFF))),
    description: text(long(AT_DESCRIPTION)), helpFile: text(long(AT_HELP_FILE)), helpContext: long(AT_HELP_CONTEXT),
    types: Array.from({ length: count }, (_, i) => {
      const at = segment(0) + i * TYPE_SIZE;
      return { kind: long(at) & 15, guid: guid(long(at + TYPE_GUID)) };
    }),
  };
}

export function readTypeLibrary(file: Uint8Array, resource: number | null = null): TypeLibraryInfo | null {
  try {
    const data = libraryData(file, resource);
    if (!data) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.length);
    return view.getUint32(0, true) === SLTG ? readChained(data, view) : readSegmented(data, view);
  } catch {
    return null; // damaged
  }
}

/** A library file in the newer format that has a name but no types */
export function emptyTypeLibrary(guid: Uint8Array, name: string, description: string, major: number): Uint8Array {
  const guids = HEADER_SIZE + SEGMENTS * SEGMENT_SIZE, names = guids + 24, strings = names + 12 + (name.length + 3 & ~3);
  const file = new Uint8Array(strings + 2 + description.length), view = new DataView(file.buffer);
  const ascii = (at: number, text: string) => file.set(new TextEncoder().encode(text), at);
  const nowhere = [AT_HELP_FILE, 0x40, 0x4C], WIN32 = 1, VERSION = 0x10002;
  view.setInt32(0, MSFT, true);
  view.setInt32(4, VERSION, true);
  view.setInt32(AT_SYSTEM, 0x40 | WIN32, true);
  view.setUint16(AT_VERSION, major, true);
  nowhere.forEach(at => view.setInt32(at, -1, true));
  for (let i = 0; i < SEGMENTS; i++) {
    const at = HEADER_SIZE + i * SEGMENT_SIZE, [offset, length] = ({ [GUIDS]: [guids, 24], [NAMES]: [names, strings - names], [STRINGS]: [strings, file.length - strings] })[i] ?? [-1, 0];
    [offset, length, -1, 15].forEach((value, field) => view.setInt32(at + field * 4, value, true));
  }
  file.set(guid, guids);
  view.setInt32(guids + 16, -2, true);
  view.setInt32(guids + 20, -1, true);
  [-1, -1, name.length].forEach((value, i) => view.setInt32(names + i * 4, value, true));
  ascii(names + 12, name);
  view.setUint16(strings, description.length, true);
  ascii(strings + 2, description);
  return file;
}
