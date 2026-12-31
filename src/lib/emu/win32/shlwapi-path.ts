import type { Emulator } from '../emulator';
import { isLeadByte } from '../memory';
import { FILE_ATTRIBUTE_DIRECTORY, INVALID_FILE_ATTRIBUTES } from './types';

const MAX_PATH = 260;
const BACKSLASH = 0x5C, SLASH = 0x2F, COLON = 0x3A, DOT = 0x2E, SPACE = 0x20;

/** Path functions of SHLWAPI, for ANSI and wide strings alike */
export function registerShlwapiPath(emu: Emulator): void {
  const shlwapi = emu.registerDll('SHLWAPI.DLL');
  const mem = emu.memory;

  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    const size = wide ? 2 : 1;
    const unit = (ptr: number) => wide ? mem.readU16(ptr) : mem.readU8(ptr);
    const terminate = (ptr: number) => wide ? mem.writeU16(ptr, 0) : mem.writeU8(ptr, 0);
    const isSeparator = (ch: number) => ch === BACKSLASH || ch === SLASH;

    /** Visit each character; the second byte of a double-byte one is skipped. Returns the end. */
    const scan = (ptr: number, visit: (ch: number, at: number) => void): number => {
      for (let ch = unit(ptr); ch; ch = unit(ptr)) {
        visit(ch, ptr);
        ptr += !wide && isLeadByte(ch) && unit(ptr + 1) ? 2 : size;
      }
      return ptr;
    };
    const attributes = (ptr: number): number => {
      const path = ptr ? wide ? mem.readUTF16String(ptr) : mem.readCString(ptr) : '';
      return path ? emu.fs.getFileAttributes(emu.resolvePath(path), emu.additionalFiles) : INVALID_FILE_ATTRIBUTES;
    };

    const pathFileExists = () => attributes(emu.readArg(0)) !== INVALID_FILE_ATTRIBUTES ? 1 : 0;
    shlwapi.register(`PathFileExists${suffix}`, 1, pathFileExists);
    // Also exported by SHELL32, by ordinal
    if (!wide) emu.registerDll('SHELL32.DLL').register('PathFileExistsA', 1, pathFileExists);

    shlwapi.register(`PathIsDirectory${suffix}`, 1, () => {
      const attrs = attributes(emu.readArg(0));
      return attrs === INVALID_FILE_ATTRIBUTES ? 0 : attrs & FILE_ATTRIBUTE_DIRECTORY;
    });

    // Pointer to the last '.' of the file name, or to the end of the string
    shlwapi.register(`PathFindExtension${suffix}`, 1, () => {
      const path = emu.readArg(0);
      if (!path) return 0;
      let dot = 0;
      const end = scan(path, (ch, at) => {
        if (ch === DOT) dot = at;
        else if (isSeparator(ch) || ch === SPACE) dot = 0;
      });
      return dot || end;
    });

    shlwapi.register(`PathFindFileName${suffix}`, 1, () => {
      const path = emu.readArg(0);
      if (!path) return 0;
      let name = path;
      scan(path, (ch, at) => {
        const next = unit(at + size);
        if ((isSeparator(ch) || ch === COLON) && next && !isSeparator(next)) name = at + size;
      });
      return name;
    });

    // Returns the end of the path
    shlwapi.register(`PathAddBackslash${suffix}`, 1, () => {
      const path = emu.readArg(0);
      if (!path) return 0;
      let last = 0;
      const end = scan(path, ch => { last = ch; });
      if (!last || last === BACKSLASH) return end;
      if ((end - path) / size + 1 >= MAX_PATH) return 0;
      if (wide) mem.writeU16(end, BACKSLASH); else mem.writeU8(end, BACKSLASH);
      terminate(end + size);
      return end + size;
    });

    // (file, patterns between semicolons)
    shlwapi.register(`PathMatchSpec${suffix}`, 2, () => {
      const [file, patterns] = [0, 1].map(i => wide ? mem.readUTF16String(emu.readArg(i)) : mem.readCString(emu.readArg(i)));
      const matches = (pattern: string) => new RegExp(`^${pattern.trimStart().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^]*').replace(/\?/g, '[^]')}$`, 'i').test(file);
      return patterns.split(';').some(pattern => pattern.trim() === '*.*' || matches(pattern)) ? 1 : 0;
    });

    shlwapi.register(`PathIsUNC${suffix}`, 1, () => {
      const path = emu.readArg(0);
      return path && unit(path) === BACKSLASH && unit(path + size) === BACKSLASH ? 1 : 0;
    });

    // Cut the path down to "X:\", "\" or "\\server\share"
    shlwapi.register(`PathStripToRoot${suffix}`, 1, () => {
      const path = emu.readArg(0);
      if (!path) return 0;
      const first = unit(path), second = first && unit(path + size);
      if (first === BACKSLASH && second === BACKSLASH) {
        const slashes: number[] = [];
        scan(path + 2 * size, (ch, at) => { if (ch === BACKSLASH) slashes.push(at); });
        if (slashes.length > 1) terminate(slashes[1]);
        return 1;
      }
      const root = first === BACKSLASH ? 1 : second === COLON && unit(path + 2 * size) === BACKSLASH ? 3 : 0;
      terminate(path + root * size);
      return root ? 1 : 0;
    });
  }
}
