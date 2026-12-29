import type { Emulator, Win16Module } from '../../emulator';
import { AtomTable } from '../atom-table';

// Win16 USER module — Global atoms

export function registerWin16UserAtom(emu: Emulator, user: Win16Module): void {
  const atoms = new AtomTable();
  const readAtomName = (farPtr: number): string =>
    (farPtr >>> 16) === 0 ? `#${farPtr & 0xFFFF}` : emu.memory.readCString(emu.resolveFarPtr(farPtr));

  // Ordinal 268: GlobalAddAtom(lpString) — 4 bytes
  user.register('GlobalAddAtom', 4, () => atoms.add(readAtomName(emu.readArg16DWord(0))), 268);

  // Ordinal 269: GlobalDeleteAtom(nAtom) — 2 bytes
  user.register('GlobalDeleteAtom', 2, () => atoms.delete(emu.readArg16(0)), 269);

  // Ordinal 270: GlobalFindAtom(lpString) — 4 bytes
  user.register('GlobalFindAtom', 4, () => atoms.find(readAtomName(emu.readArg16DWord(0))), 270);

  // Ordinal 271: GlobalGetAtomName(nAtom, lpBuffer, nSize) — 8 bytes (2+4+2)
  user.register('GlobalGetAtomName', 8, () => {
    const [atom, lpBuffer, nSize] = emu.readPascalArgs16([2, 4, 2]);
    return emu.writeString16(emu.resolveFarPtr(lpBuffer), atoms.name(atom), nSize);
  }, 271);
}
