import type { Emulator } from './emulator';
import { IniText, type IniSettings } from '../ini-text';
import { ProfileStore } from '../profile-store';
import { decodeMBCS, encodeMBCS } from './memory';

export const WIN_INI = 'win.ini';
const WINDOWS_FOLDER = 'C:\\WINDOWS\\';
const UTF16_MARK = [0xFF, 0xFE];

/** Settings of the files in the Windows folder, which are kept in a store of their own */
class StoredIni implements IniSettings {
  constructor(private readonly store: ProfileStore, private readonly file: string) {}
  sections(): string[] { return this.store.getSectionNames(this.file); }
  entries(section: string): [string, string][] {
    return this.store.getSectionKeys(this.file, section).map(key => [key, this.store.getString(this.file, section, key, '')]);
  }
  get(section: string, key: string): string | undefined {
    return this.store.getSectionKeys(this.file, section).includes(key.toLowerCase()) ? this.store.getString(this.file, section, key, '') : undefined;
  }
  set(section: string, key: string | null, value: string | null): void { this.store.writeString(this.file, section, key, value); }
}

const isUtf16 = (bytes: Uint8Array) => UTF16_MARK.every((byte, i) => bytes[i] === byte);

function encodeText(text: string, wide: boolean): Uint8Array {
  if (!wide) return encodeMBCS(text);
  return Uint8Array.from([...UTF16_MARK, ...Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)).flatMap(c => [c & 0xFF, c >> 8])]);
}

/**
 * Work on an INI file as the last step of an API handler, which returns this function's result.
 * A name without a folder is a file in the Windows folder.
 */
export function useIniFile(emu: Emulator, name: string, work: (ini: IniSettings) => number): number | undefined {
  const path = /[\\/:]/.test(name) ? emu.fs.resolvePath(name) : WINDOWS_FOLDER + name;
  const inWindows = path.toUpperCase().startsWith(WINDOWS_FOLDER);
  const found = emu.fs.findFile(path, emu.additionalFiles);
  const file = inWindows && found?.source !== 'external' ? null : found;
  const stored = new StoredIni(emu.profileStore ??= new ProfileStore(), name);
  if (!file && inWindows) return work(stored);

  const workOn = (data: Uint8Array): number => {
    const wide = isUtf16(data);
    const ini = new IniText(wide ? new TextDecoder('utf-16le').decode(data) : decodeMBCS(data));
    const result = work(ini);
    if (ini.changed) emu.fs.writeFile(path, encodeText(ini.toString(), wide));
    return result;
  };
  if (!file) {
    // Settings saved before there were real files are only in the store
    const text = stored.sections().map(section => `[${section}]\r\n${stored.entries(section).map(entry => entry.join('=') + '\r\n').join('')}`);
    return workOn(encodeMBCS(text.join('')));
  }
  const loaded = emu.fs.loadedData(file, emu.additionalFiles, path);
  if (loaded) return workOn(loaded);
  const complete = emu.suspendCall();
  emu.fs.fetchFileData(file, emu.additionalFiles, path).catch(() => null)
    .then(data => complete(() => workOn(data ? new Uint8Array(data) : new Uint8Array(0))));
  return undefined;
}

const unquote = (value: string) => /^(["'])(.*)\1$/.exec(value)?.[2] ?? value;

/** Fill a buffer that counts in bytes or, for wide text, in characters; returns what was written without the end */
function writeText(emu: Emulator, buffer: number, size: number, text: string, wide: boolean, reserved: number): number {
  const units = wide ? Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)) : encodeMBCS(text);
  const count = Math.min(units.length, size - reserved);
  for (let i = 0; i < count + reserved; i++) {
    const unit = i < count ? units[i] : 0;
    if (wide) emu.memory.writeU16(buffer + i * 2, unit); else emu.memory.writeU8(buffer + i, unit);
  }
  return count;
}

/** Write strings one after the other, each with its end, and one more end */
function writeList(emu: Emulator, buffer: number, size: number, items: string[], wide: boolean): number {
  if (!buffer || size < 2) return 0;
  const text = items.map(item => item + '\0').join('');
  return writeText(emu, buffer, size, text, wide, text && text.length < size ? 1 : 2);
}

interface IniQuery { file: string; section: string | null; key: string | null; fallback: string; buffer: number; size: number; wide?: boolean }

/** GetPrivateProfileString: a value, or the names of the keys or sections when no key or section is given */
export function iniString(emu: Emulator, { file, section, key, fallback, buffer, size, wide = false }: IniQuery): number | undefined {
  if (!buffer || !size) return 0;
  return useIniFile(emu, file, ini => {
    if (section === null) return writeList(emu, buffer, size, ini.sections(), wide);
    if (key === null) return writeList(emu, buffer, size, ini.entries(section).map(([name]) => name), wide);
    const value = ini.get(section, key);
    if (emu.traceApi) console.log(`[INI] ${file} [${section}] ${key} = ${value ?? `(default) ${fallback}`}`);
    return writeText(emu, buffer, size, value === undefined ? fallback.trimEnd() : unquote(value), wide, 1);
  });
}

/** GetPrivateProfileInt */
export function iniNumber(emu: Emulator, file: string, section: string, key: string, fallback: number): number | undefined {
  return useIniFile(emu, file, ini => {
    const value = ini.get(section, key);
    return value === undefined ? fallback : parseInt(unquote(value)) || 0;
  });
}

/** WritePrivateProfileString */
export function writeIni(emu: Emulator, file: string, section: string | null, key: string | null, value: string | null): number | undefined {
  if (section === null) return 1; // only empties a cache
  return useIniFile(emu, file, ini => { ini.set(section, key, value); return 1; });
}

/** GetPrivateProfileSection: the lines of a section */
export function iniSection(emu: Emulator, file: string, section: string, buffer: number, size: number, wide = false): number | undefined {
  return useIniFile(emu, file, ini => writeList(emu, buffer, size, ini.entries(section).map(entry => entry.join('=')), wide));
}

/** WritePrivateProfileSection: put other lines into a section */
export function writeIniSection(emu: Emulator, file: string, section: string, lines: string[] | null): number | undefined {
  return useIniFile(emu, file, ini => {
    ini.set(section, null, null);
    for (const line of lines ?? []) {
      const at = line.indexOf('=');
      ini.set(section, at < 0 ? line : line.slice(0, at), at < 0 ? '' : line.slice(at + 1));
    }
    return 1;
  });
}

/** GetPrivateProfileSectionNames */
export function iniSectionNames(emu: Emulator, file: string, buffer: number, size: number, wide = false): number | undefined {
  return useIniFile(emu, file, ini => writeList(emu, buffer, size, ini.sections(), wide));
}
