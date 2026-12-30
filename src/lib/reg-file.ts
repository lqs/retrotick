import { REG_BINARY, REG_DWORD, REG_SZ } from './emu/win32/types';
import type { RegistryStore } from './registry-store';

const HKEY_CLASSES_ROOT = 0x80000000;
const ROOTS = new Map([
  ['HKEY_CLASSES_ROOT', HKEY_CLASSES_ROOT],
  ['HKEY_CURRENT_USER', 0x80000001],
  ['HKEY_LOCAL_MACHINE', 0x80000002],
  ['HKEY_USERS', 0x80000003],
  ['HKEY_CURRENT_CONFIG', 0x80000005],
]);

export function isRegFile(name?: string): boolean {
  return !!name && name.toLowerCase().endsWith('.reg');
}

function decode(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes);
  return new TextDecoder('windows-1252').decode(bytes);
}

const unescape = (s: string) => s.replace(/\\(.)/g, '$1');

/** Strings are stored in the ANSI form that RegSetValueExA leaves */
function stringData(s: string): Uint8Array {
  return Uint8Array.from([...s, '\0'], c => c.charCodeAt(0) & 0xFF);
}

function parseData(text: string): { type: number; data: Uint8Array } | null {
  const quoted = /^"((?:[^"\\]|\\.)*)"/.exec(text);
  if (quoted) return { type: REG_SZ, data: stringData(unescape(quoted[1])) };
  const dword = /^dword:([0-9a-f]{1,8})/i.exec(text);
  if (dword) return { type: REG_DWORD, data: new Uint8Array(Uint32Array.of(parseInt(dword[1], 16)).buffer) };
  const hex = /^hex(?:\(([0-9a-f]+)\))?:([0-9a-f,\s]*)/i.exec(text);
  if (!hex) return null;
  const data = Uint8Array.from(hex[2].split(',').map(b => b.trim()).filter(Boolean), b => parseInt(b, 16));
  return { type: hex[1] ? parseInt(hex[1], 16) : REG_BINARY, data };
}

function deleteTree(registry: RegistryStore, root: number, path: string): void {
  const key = registry.openKey(root, path);
  if (key === null) return;
  for (let name = registry.enumKey(key, 0); name !== null; name = registry.enumKey(key, 0)) {
    deleteTree(registry, root, `${path}\\${name}`);
  }
  registry.closeKey(key);
  const cut = path.lastIndexOf('\\');
  const parent = cut < 0 ? root : registry.openKey(root, path.slice(0, cut));
  if (parent === null) return;
  registry.deleteKey(parent, path.slice(cut + 1));
  if (cut >= 0) registry.closeKey(parent);
}

/** The files of Windows 3.1: default values below HKEY_CLASSES_ROOT, one a line; everything else is remarks */
function importClassNames(registry: RegistryStore, lines: string[]): boolean {
  for (const line of lines) {
    const entry = /^HKEY_CLASSES_ROOT\\(.*?)(?:\s*=\s?(.*))?$/i.exec(line);
    const key = entry && registry.createKey(HKEY_CLASSES_ROOT, entry[1]);
    if (!key) continue;
    if (entry[2] !== undefined) registry.setValue(key.handle, '', REG_SZ, stringData(entry[2]));
    registry.closeKey(key.handle);
  }
  return true;
}

/** Merge a .reg file into the registry; false when it is not a registry file */
export function importRegFile(registry: RegistryStore, file: ArrayBuffer): boolean {
  const text = decode(file).replace(/^\uFEFF/, '').replace(/\\\r?\n\s*/g, '');
  const lines = text.split(/\r?\n/).map(line => line.trim());
  if (lines[0] === 'REGEDIT') return importClassNames(registry, lines);
  if (!/^(REGEDIT4|Windows Registry Editor Version 5\.00)$/.test(lines[0])) return false;

  let key: number | null = null;
  for (const line of lines.slice(1)) {
    const section = /^\[(-?)([^\\\]]+)\\?(.*)\]$/.exec(line);
    if (section) {
      if (key !== null) registry.closeKey(key);
      key = null;
      const root = ROOTS.get(section[2].toUpperCase());
      if (root === undefined) continue;
      if (section[1]) {
        if (section[3]) deleteTree(registry, root, section[3]);
      } else {
        key = registry.createKey(root, section[3])?.handle ?? null;
      }
      continue;
    }
    const entry = /^(?:@|"((?:[^"\\]|\\.)*)")\s*=\s*(.*)$/.exec(line);
    if (!entry || key === null) continue;
    const name = unescape(entry[1] ?? '');
    const value = parseData(entry[2]);
    if (value) registry.setValue(key, name, value.type, value.data);
    else if (entry[2].startsWith('-')) registry.deleteValue(key, name);
  }
  if (key !== null) registry.closeKey(key);
  return true;
}
