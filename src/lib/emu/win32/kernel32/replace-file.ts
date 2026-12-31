import type { Emulator } from '../../emulator';
import { ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND } from '../types';

/** ReplaceFile(replaced, replacement, backup, flags, reserved, reserved) */
export function registerReplaceFile(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL'), { fs } = emu;
  for (const wide of [false, true]) {
    kernel32.register(`ReplaceFile${wide ? 'W' : 'A'}`, 6, () => {
      const [replaced, replacement, backup] = [0, 1, 2].map(i => {
        const address = emu.readArg(i);
        return address ? emu.resolvePath(wide ? emu.memory.readUTF16String(address) : emu.memory.readCString(address)) : '';
      });
      const old = fs.findFile(replaced, emu.additionalFiles), fresh = fs.findFile(replacement, emu.additionalFiles);
      if (!old || !fresh) { emu.lastError = ERROR_FILE_NOT_FOUND; return 0; }
      const complete = emu.suspendCall();
      const read = async (file: typeof old, path: string) => new Uint8Array(await fs.fetchFileData(file, emu.additionalFiles, path) ?? []);
      void (async () => {
        const before = backup ? await read(old, replaced) : null, data = await read(fresh, replacement);
        const written = (!before || fs.writeFile(backup, before)) && fs.writeFile(replaced, data);
        if (written) fs.deleteFile(replacement);
        complete(() => {
          if (!written) emu.lastError = ERROR_PATH_NOT_FOUND;
          return written ? 1 : 0;
        });
      })();
      return undefined;
    });
  }
}
