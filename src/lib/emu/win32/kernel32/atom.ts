import { AtomTable } from '../../atom-table';
import type { Emulator } from '../../emulator';
import { ERROR_FILE_NOT_FOUND, ERROR_INVALID_HANDLE } from '../types';

const FIRST_STRING_ATOM = 0xC000;

/** Atoms: numbers for strings, in a table of the process and in one that all programs of the desktop share */
export function registerAtom(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL'), { memory } = emu;

  const nameAt = (address: number, wide: boolean): string =>
    (address < 0x10000 ? `#${address}` : wide ? memory.readUTF16String(address) : memory.readCString(address));

  const register = (prefix: string, table: () => AtomTable) => {
    for (const wide of [false, true]) {
      const suffix = wide ? 'W' : 'A';
      kernel32.register(`${prefix}AddAtom${suffix}`, 1, () => table().add(nameAt(emu.readArg(0), wide)));
      kernel32.register(`${prefix}FindAtom${suffix}`, 1, () => {
        const atom = table().find(nameAt(emu.readArg(0), wide));
        if (!atom) emu.lastError = ERROR_FILE_NOT_FOUND;
        return atom;
      });
      kernel32.register(`${prefix}GetAtomName${suffix}`, 3, () => { // (atom, buffer, size)
        const name = table().name(emu.readArg(0) & 0xFFFF), buffer = emu.readArg(1), size = emu.readArg(2);
        if (!name || !size) { emu.lastError = ERROR_INVALID_HANDLE; return 0; }
        if (!wide) return memory.writeAnsi(buffer, name, size);
        const text = name.slice(0, size - 1);
        memory.writeUTF16String(buffer, text);
        return text.length;
      });
    }
    kernel32.register(`${prefix}DeleteAtom`, 1, () => {
      const atom = emu.readArg(0) & 0xFFFF;
      if (atom < FIRST_STRING_ATOM) return 0;
      const left = table().delete(atom);
      if (left) emu.lastError = ERROR_INVALID_HANDLE;
      return left;
    });
  };
  const own = new AtomTable();
  register('', () => own);
  register('Global', () => emu.session.atoms);
  kernel32.register('InitAtomTable', 1, () => 1);
}
