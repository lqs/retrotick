import type { Emulator } from '../../emulator';
import { ERROR_DIRECTORY, ERROR_FILE_EXISTS, FILE_ATTRIBUTE_DIRECTORY } from '../types';

const PREFIX_LENGTH = 3;
const UNIQUE_MASK = 0xFFFF;
const INVALID_FILE_ATTRIBUTES = 0xFFFFFFFF;

/** GetTempFileName: names a temporary file and, when it picks the number itself, creates it */
export function registerTempFile(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');
  let next = Date.now() & UNIQUE_MASK;

  const getTempFileName = (wide: boolean): number => {
    const [pathPtr, prefixPtr, unique, buffer] = [0, 1, 2, 3].map(i => emu.readArg(i));
    const read = (ptr: number) => wide ? emu.memory.readUTF16String(ptr) : emu.memory.readCString(ptr);
    const dir = pathPtr ? read(pathPtr) : '';
    const attributes = emu.fs.getFileAttributes(dir || '.', emu.additionalFiles);
    if (attributes === INVALID_FILE_ATTRIBUTES || !(attributes & FILE_ATTRIBUTE_DIRECTORY)) {
      emu.lastError = ERROR_DIRECTORY;
      return 0;
    }
    const base = (dir && !/[\\/]$/.test(dir) ? dir + '\\' : dir)
      + (prefixPtr ? read(prefixPtr).slice(0, PREFIX_LENGTH) : '');
    const nameOf = (n: number) => `${base}${n.toString(16).toUpperCase()}.TMP`;

    let number = unique & UNIQUE_MASK;
    if (!number) {
      for (let tries = 0; tries < UNIQUE_MASK && !number; tries++) {
        next = (next + 1) & UNIQUE_MASK || 1;
        if (!emu.fs.findFile(emu.resolvePath(nameOf(next)), emu.additionalFiles)) number = next;
      }
      if (!number) {
        emu.lastError = ERROR_FILE_EXISTS;
        return 0;
      }
      emu.fs.createEmptyFile(emu.resolvePath(nameOf(number)));
    }
    if (wide) emu.memory.writeUTF16String(buffer, nameOf(number));
    else emu.memory.writeCString(buffer, nameOf(number));
    return number;
  };
  kernel32.register('GetTempFileNameA', 4, () => getTempFileName(false));
  kernel32.register('GetTempFileNameW', 4, () => getTempFileName(true));
}
