import type { Emulator } from '../emulator';
import type { InfText } from '../../inf-text';
import { encodeMBCS } from '../memory';
import { HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, HKEY_USERS, REG_BINARY, REG_DWORD, REG_EXPAND_SZ, REG_MULTI_SZ, REG_NONE, REG_SZ } from './types';

export interface OpenInf { text: InfText; folder: string; folders: Map<number, string> }
export interface FileCopy { source: string; target: string }

const DIRID_ABSOLUTE = -1, DIRID_ABSOLUTE_16BIT = 0xFFFF, DIRID_SOURCE = 1;
const FOLDERS: Record<number, string> = {
  10: 'C:\\WINDOWS', 11: 'C:\\WINDOWS\\SYSTEM32', 12: 'C:\\WINDOWS\\SYSTEM32\\DRIVERS', 17: 'C:\\WINDOWS\\INF', 18: 'C:\\WINDOWS\\HELP',
  20: 'C:\\WINDOWS\\FONTS', 24: 'C:', 25: 'C:\\WINDOWS', 30: 'C:', 50: 'C:\\WINDOWS\\SYSTEM', 53: 'D:', 54: 'C:',
};
const ROOT_KEYS: Record<string, number> = { HKCR: HKEY_CLASSES_ROOT, HKCU: HKEY_CURRENT_USER, HKLM: HKEY_LOCAL_MACHINE, HKU: HKEY_USERS };

const FLG_ADDREG_BINVALUETYPE = 1, FLG_ADDREG_NOCLOBBER = 2, FLG_ADDREG_DELVAL = 4, FLG_ADDREG_KEYONLY = 0x10;
const FLG_ADDREG_TYPE_MASK = 0xFFFF0000 | FLG_ADDREG_BINVALUETYPE;
const FLG_ADDREG_TYPE_MULTI_SZ = 0x10000, FLG_ADDREG_TYPE_EXPAND_SZ = 0x20000, FLG_ADDREG_TYPE_DWORD = 0x10001, FLG_ADDREG_TYPE_NONE = 0x20001;

/** A number as INF files have them: decimal, or hexadecimal after 0x */
export const infNumber = (text: string | undefined): number => Number(text?.trim() || 0) || 0;
export const joinPath = (...parts: string[]): string => parts.filter(part => part).map(part => part.replace(/\\+$/, '')).join('\\');

export function infFolder(inf: OpenInf, id: number): string | undefined {
  return inf.folders.get(id) ?? (id === DIRID_SOURCE ? inf.folder : FOLDERS[id]);
}
export const expandInf = (inf: OpenInf, text: string): string => inf.text.expand(text, id => infFolder(inf, id));

/** Fields of every line in the sections that a directive such as CopyFiles names; `@` stands before a file instead */
function* directive(inf: OpenInf, section: string, name: string): Generator<{ section: string; fields: string[] }> {
  for (const line of inf.text.section(section)?.lines ?? []) {
    if (line.key?.toLowerCase() !== name.toLowerCase()) continue;
    for (const entry of line.fields.map(field => expandInf(inf, field))) {
      if (entry.startsWith('@')) { yield { section: '', fields: [entry.slice(1)] }; continue; }
      for (const { key, fields } of inf.text.section(entry)?.lines ?? []) {
        yield { section: entry, fields: (key === null ? fields : [key, ...fields]).map(field => expandInf(inf, field)) };
      }
    }
  }
}

function targetFolder(inf: OpenInf, section: string): string {
  const line = (section ? inf.text.find('DestinationDirs', section) : undefined) ?? inf.text.find('DestinationDirs', 'DefaultDestDir');
  const id = infNumber(line?.fields[0]), below = expandInf(inf, line?.fields[1] ?? '');
  if (line && (id === DIRID_ABSOLUTE || id === DIRID_ABSOLUTE_16BIT)) return below;
  return joinPath(infFolder(inf, id) ?? FOLDERS[11], below);
}

/** What the CopyFiles lines of a section ask for */
export function filesToCopy(inf: OpenInf, section: string, sourceRoot: string): FileCopy[] {
  return [...directive(inf, section, 'CopyFiles')].map(({ section: list, fields: [name, sourceName] }) => {
    const source = sourceName || name, [disk, below] = inf.text.find('SourceDisksFiles', source)?.fields ?? [];
    const diskFolder = disk ? inf.text.find('SourceDisksNames', disk)?.fields[3] : undefined;
    return { source: joinPath(sourceRoot || inf.folder, diskFolder ?? '', below ?? '', source), target: joinPath(targetFolder(inf, list), name) };
  });
}

export const filesToDelete = (inf: OpenInf, section: string): string[] =>
  [...directive(inf, section, 'DelFiles')].map(({ section: list, fields: [name] }) => joinPath(targetFolder(inf, list), name));

/** Like the files that Windows protects, DLLs that the emulator has itself stay as they are */
function isProtected(emu: Emulator, path: string): boolean {
  const name = path.toUpperCase().split('\\').pop()!, prefix = name + ':';
  if (!path.toUpperCase().startsWith('C:\\WINDOWS\\')) return false;
  for (const api of emu.apiDefs.keys()) if (api.startsWith(prefix)) return true;
  return false;
}

/** Copies files one after the other; whether all of them were there */
export async function copyFiles(emu: Emulator, files: FileCopy[]): Promise<boolean> {
  let complete = true;
  for (const { source, target } of files) {
    const from = emu.fs.resolvePath(source), to = emu.fs.resolvePath(target);
    if (isProtected(emu, to)) continue;
    const file = emu.fs.findFile(from, emu.additionalFiles);
    const data = file && await emu.fs.fetchFileData(file, emu.additionalFiles, from).catch(() => null);
    console.log(`[SETUP] "${source}" -> "${target}"${data ? '' : ' not found'}`);
    if (data) emu.fs.writeFile(to, new Uint8Array(data)); else complete = false;
  }
  return complete;
}

function valueOf(flags: number, fields: string[]): { type: number; data: Uint8Array } {
  const bytes = (): Uint8Array => Uint8Array.from(fields.filter(field => field.trim()), field => parseInt(field, 16));
  const text = (value: string): Uint8Array => Uint8Array.from([...encodeMBCS(value), 0]);
  switch (flags & FLG_ADDREG_TYPE_MASK) {
    case 0: return { type: REG_SZ, data: text(fields.join(',')) };
    case FLG_ADDREG_TYPE_EXPAND_SZ: return { type: REG_EXPAND_SZ, data: text(fields.join(',')) };
    case FLG_ADDREG_TYPE_MULTI_SZ: return { type: REG_MULTI_SZ, data: text(fields.map(field => field + '\0').join('')) };
    case FLG_ADDREG_TYPE_DWORD: {
      if (fields.length === 4) return { type: REG_DWORD, data: bytes() };
      const data = new Uint8Array(4);
      new DataView(data.buffer).setUint32(0, infNumber(fields[0]), true);
      return { type: REG_DWORD, data };
    }
    case FLG_ADDREG_TYPE_NONE: return { type: REG_NONE, data: bytes() };
    case FLG_ADDREG_BINVALUETYPE: return { type: REG_BINARY, data: bytes() };
    default: return { type: (flags & FLG_ADDREG_TYPE_MASK) >>> 16, data: bytes() };
  }
}

/** Carry out the DelReg and AddReg lines of a section; HKR stands for `relativeKey` */
export function changeRegistry(emu: Emulator, inf: OpenInf, section: string, relativeKey: number): void {
  const registry = emu.registryStore;
  if (!registry) return;
  const rootKey = (name: string) => name.toUpperCase() === 'HKR' ? relativeKey : ROOT_KEYS[name.toUpperCase()];
  for (const { fields: [root, subKey = '', name] } of directive(inf, section, 'DelReg')) {
    const parent = rootKey(root);
    if (!parent) continue;
    if (!name) { if (subKey) registry.deleteTree(parent, subKey); continue; }
    const key = registry.openKey(parent, subKey);
    if (key === null) continue;
    registry.deleteValue(key, name);
    registry.closeKey(key);
  }
  for (const { fields: [root, subKey = '', name = '', flagText, ...data] } of directive(inf, section, 'AddReg')) {
    const parent = rootKey(root), flags = infNumber(flagText);
    const key = parent ? registry.createKey(parent, subKey)?.handle : undefined;
    if (key === undefined) continue;
    if (flags & FLG_ADDREG_DELVAL && !(flags & FLG_ADDREG_BINVALUETYPE)) registry.deleteValue(key, name);
    else if (!(flags & FLG_ADDREG_KEYONLY) && (name || data.length) && !(flags & FLG_ADDREG_NOCLOBBER && registry.queryValue(key, name))) {
      const value = valueOf(flags, data);
      registry.setValue(key, name, value.type, value.data, false);
    }
    registry.closeKey(key);
  }
}
