import type { Emulator } from '../../emulator';
import { encodeMBCS } from '../../memory';

const FILE_ATTRIBUTE_DIRECTORY = 0x10, INVALID_FILE_ATTRIBUTES = 0xFFFFFFFF;
const SYSTEM_FOLDERS = ['C:\\WINDOWS\\SYSTEM32', 'C:\\WINDOWS\\SYSTEM', 'C:\\WINDOWS'];

/** Full path of a file, looked for where programs expect it: with the program, in the current folder, then in those of Windows */
export function searchPath(emu: Emulator, name: string, folders?: string[]): string | null {
  const isFile = (path: string): boolean => {
    const attributes = emu.fs.getFileAttributes(path, emu.additionalFiles) >>> 0;
    return attributes !== INVALID_FILE_ATTRIBUTES && !(attributes & FILE_ATTRIBUTE_DIRECTORY);
  };
  const candidates = /^([A-Z]:|\\)/i.test(name) ? [emu.resolvePath(name)]
    : folders ? folders.map(folder => `${folder.replace(/\\$/, '')}\\${name}`)
      : [emu.exePath.replace(/[^\\]*$/, name), emu.resolvePath(name), ...SYSTEM_FOLDERS.map(folder => `${folder}\\${name}`)];
  return candidates.find(isFile) ?? null;
}

export function registerSearchPath(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL'), { memory } = emu;
  const search = (wide: boolean) => (): number => { // (folders, name, extension, size, buffer, last part)
    const [folders, namePtr, extension, size, buffer, lastPart] = [0, 1, 2, 3, 4, 5].map(i => emu.readArg(i));
    const read = (at: number) => (!at ? '' : wide ? memory.readUTF16String(at) : memory.readCString(at));
    const name = read(namePtr), full = /\.[^\\]*$/.test(name) ? name : name + read(extension);
    const path = name && searchPath(emu, full, folders ? read(folders).split(';').filter(Boolean) : undefined);
    if (!path) return 0;
    const lengthOf = (text: string) => (wide ? text.length : encodeMBCS(text).length), length = lengthOf(path);
    if (size <= length) return length + 1;
    if (wide) memory.writeUTF16String(buffer, path); else memory.writeCString(buffer, path);
    if (lastPart) memory.writeU32(lastPart, buffer + lengthOf(path.slice(0, path.lastIndexOf('\\') + 1)) * (wide ? 2 : 1));
    return length;
  };
  kernel32.register('SearchPathA', 6, search(false));
  kernel32.register('SearchPathW', 6, search(true));
}
