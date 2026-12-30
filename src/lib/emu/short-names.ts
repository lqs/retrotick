import type { DirEntry, FileManager } from './file-manager';
import { decodeMBCS, encodeMBCS, fitMBCS, getAnsiCodePage } from './memory';

/** 8.3 names as Windows 95 gives them to long file names: what DOS and Win16 programs see */

const MAX_BASE = 8, MAX_EXTENSION = 3;
/** Printable ASCII characters that only long names may have, and the space */
const LONG_NAME_ONLY = /[ +,;=[\]]/g;
const NO_FILES = new Map<string, ArrayBuffer>();
/** The number stands at the end of the base name */
const NUMBERED = /[^\\]~\d+(\.[^\\]*)?(\\|$)/;

/** Names given so far; they stay the same as long as the page is open. All keys are uppercase. */
const shortNames = new Map<string, string>(); // code page, folder and long name
const longNames = new Map<string, string>(); // folder and short name

const byteLength = (text: string): number => encodeMBCS(text).length;

/** As many whole characters as fit into `size` bytes */
const cut = (text: string, size: number): string => decodeMBCS(fitMBCS(text, size));

/** What the code page lacks becomes an underscore, like the characters that short names may not have */
const permitted = (text: string): string =>
  decodeMBCS(encodeMBCS(text.toUpperCase(), undefined, '_'.charCodeAt(0))).replace(LONG_NAME_ONLY, '_');

function isShort(name: string): boolean {
  if (name === '.' || name === '..') return true;
  const [base, extension = '', ...more] = name.split('.');
  return !more.length && !!base && permitted(name) === name.toUpperCase()
    && byteLength(base) <= MAX_BASE && byteLength(extension) <= MAX_EXTENSION;
}

const shortKey = (folder: string, name: string): string => `${getAnsiCodePage()}|${folder}\\${name}`.toUpperCase();
const longKey = (folder: string, name: string): string => `${folder}\\${name}`.toUpperCase();

/** The short name of a file in a folder (given by its long path without a backslash at the end) */
function shortName(folder: string, name: string, taken: Set<string>): string {
  if (isShort(name)) return name;
  const key = shortKey(folder, name), known = shortNames.get(key);
  if (known) return known;
  const compact = permitted(name.replace(/ /g, '')), dot = compact.lastIndexOf('.');
  const base = (dot > 0 ? compact.slice(0, dot) : compact).replace(/\./g, '');
  const extension = dot > 0 ? cut(compact.slice(dot + 1), MAX_EXTENSION) : '';
  for (let number = 1; ; number++) {
    const tail = `~${number}`, short = cut(base, MAX_BASE - tail.length) + tail + (extension && `.${extension}`);
    const other = longNames.get(longKey(folder, short));
    if (taken.has(short) || (other && other.toUpperCase() !== name.toUpperCase())) continue;
    shortNames.set(key, short);
    longNames.set(longKey(folder, short), name);
    return short;
  }
}

function listed(fs: FileManager, folder: string, files: Map<string, ArrayBuffer>): { entries: DirEntry[]; taken: Set<string> } {
  const entries = fs.getVirtualDirListing(`${folder}\\*`, files);
  return { entries, taken: new Set(entries.map(entry => entry.name.toUpperCase())) };
}

/** Changes the parts of a path one after the other; `change` gets the long path of the folder */
function mapParts(path: string, change: (folder: string, part: string) => { long: string; result: string }): string {
  const [drive, ...parts] = path.split('\\');
  let folder = drive;
  const results = [drive];
  for (const part of parts) {
    const { long, result } = part ? change(folder, part) : { long: part, result: part };
    folder += `\\${long}`;
    results.push(result);
  }
  return results.join('\\');
}

/** The path that DOS and Win16 programs get for a full path */
export function shortPath(fs: FileManager, path: string, files = NO_FILES): string {
  if (!/^[A-Z]:\\/i.test(path)) return path;
  return mapParts(path, (folder, part) => ({
    long: part, result: isShort(part) ? part : shortName(folder, part, listed(fs, folder, files).taken),
  }));
}

/** The path with the long names of files that were given by their short ones */
export function longPath(fs: FileManager, path: string): string {
  if (!NUMBERED.test(path) || !/^[A-Z]:\\/i.test(path)) return path;
  return mapParts(path, (folder, part) => {
    if (!NUMBERED.test(part)) return { long: part, result: part };
    const { entries, taken } = listed(fs, folder, NO_FILES);
    if (!taken.has(part.toUpperCase())) for (const { name } of entries) shortName(folder, name, taken);
    const long = taken.has(part.toUpperCase()) ? part : longNames.get(longKey(folder, part)) ?? part;
    return { long, result: long };
  });
}

/** Whether a name fits a pattern: * stands for any characters, ? for one */
export function matchesPattern(name: string, pattern: string): boolean {
  if (pattern === '*.*' || pattern === '*') return true;
  const expression = pattern.toUpperCase().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${expression}$`).test(name.toUpperCase());
}

export interface ShortEntry extends DirEntry { long: string }

/** Files with their short names; the pattern may fit either name */
export function shortListing(fs: FileManager, spec: string, files: Map<string, ArrayBuffer>): ShortEntry[] {
  const found = new Set(fs.getVirtualDirListing(spec, files).map(entry => entry.name.toUpperCase()));
  const slash = spec.lastIndexOf('\\'), folder = spec.slice(0, slash), pattern = spec.slice(slash + 1);
  const { entries, taken } = listed(fs, folder, files);
  return entries.map(entry => ({ ...entry, long: entry.name, name: shortName(folder, entry.name, taken) }))
    .filter(({ long, name }) => found.has(long.toUpperCase()) || (name !== long && matchesPattern(name, pattern)));
}
