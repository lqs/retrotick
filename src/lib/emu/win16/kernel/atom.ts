import type { Emulator, Win16Module } from '../../emulator';
import type { KernelState } from './index';

export function registerKernelAtom(kernel: Win16Module, emu: Emulator, state: KernelState): void {
  // A far pointer with a zero selector is MAKEINTATOM(n)
  const readAtomName = (farPtr: number): string =>
    (farPtr >>> 16) === 0 ? `#${farPtr & 0xFFFF}` : emu.memory.readCString(emu.resolveFarPtr(farPtr));

  // --- Ordinal 68: InitAtomTable(size) — 2 bytes (word) ---
  kernel.register('InitAtomTable', 2, () => 1, 68);

  // --- Ordinal 69: FindAtom(str) — 4 bytes (str) ---
  kernel.register('FindAtom', 4, () => state.atoms.find(readAtomName(emu.readArg16DWord(0))), 69);

  // --- Ordinal 70: AddAtom(str) — 4 bytes (str) ---
  kernel.register('AddAtom', 4, () => state.atoms.add(readAtomName(emu.readArg16DWord(0))), 70);

  // --- Ordinal 71: DeleteAtom(word) — 2 bytes ---
  kernel.register('DeleteAtom', 2, () => state.atoms.delete(emu.readArg16(0)), 71);

  // --- Ordinal 72: GetAtomName(word ptr word) — 8 bytes (word+ptr+word) ---
  kernel.register('GetAtomName', 8, () => {
    const [atom, lpBuffer, nSize] = emu.readPascalArgs16([2, 4, 2]);
    return emu.writeString16(emu.resolveFarPtr(lpBuffer), state.atoms.name(atom), nSize);
  }, 72);

  // --- Ordinal 73: GetAtomHandle(word) — 2 bytes ---
  kernel.register('GetAtomHandle', 2, () => {
    const atom = emu.readArg16(0);
    return state.atoms.name(atom) ? atom : 0;
  }, 73);
}
