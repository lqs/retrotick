import type { Emulator, Win16Module } from '../../emulator';
import type { KernelState } from './index';
import { WIN_FLAGS } from '../../ne-loader';
import { handleDosInt } from '../../dos/index';
import { TILE_SIZE, hwSelector } from '../../ne-selectors';
import { getEnvironmentSelector } from './psp';

const DOS_INT = 0x21;
const WINDOWS_VERSION = 0x5F03; // 3.95, as Windows 95 and later tell 16-bit programs
const DOS_VERSION = 0x0500; // 5.0
const DOS_GET_VECTOR = 0x35;
const BIOS_ROM_WINDOW = 0x1F;

/** DOS and BIOS services for a protected-mode program */
/** Length of an INT instruction */
const SIZEOF_INT = 2;

export function handleNeInterrupt(emu: Emulator, vector: number): boolean {
  const { cpu } = emu;
  const service = cpu.getReg8(4);
  if (!handleDosInt(cpu, vector, emu)) return false;
  if (vector === DOS_INT && service === DOS_GET_VECTOR && !cpu.segBases.has(cpu.es)) {
    // Default handlers live in the BIOS; programs need a selector they can load
    const rom = hwSelector(BIOS_ROM_WINDOW);
    if (!cpu.segBases.has(rom)) cpu.segBases.set(rom, rom * TILE_SIZE);
    cpu.es = rom;
  }
  return true;
}

export function registerKernelDos(kernel: Win16Module, emu: Emulator, state: KernelState): void {
  const fs = emu.fs;

  // --- Ordinal 3: GetVersion() — 0 bytes ---
  kernel.register('GetVersion', 0, () => (DOS_VERSION << 16) | WINDOWS_VERSION, 3);

  // --- Ordinal 39: GetTickCount() — 0 bytes ---
  kernel.register('GetTickCount', 0, () => Date.now() & 0xFFFFFFFF, 39);

  // --- Ordinal 41: EnableDos() — 0 bytes ---
  kernel.register('EnableDos', 0, () => 0, 41);

  // --- Ordinal 42: DisableDos() — 0 bytes ---
  kernel.register('DisableDos', 0, () => 0, 42);

  // --- Ordinal 92: GetTempDrive(word) — 2 bytes ---
  kernel.register('GetTempDrive', 2, () => 0x43, 92); // 'C'

  // --- Ordinal 102: DOS3Call() — 0 bytes, register-based ---
  // Delegates to the shared INT 21h handler in dos-int.ts
  // Must return current DX:AX so emuCompleteThunk16 preserves the INT 21h results
  kernel.register('DOS3Call', 0, () => {
    handleNeInterrupt(emu, DOS_INT);
    if (emu._dosFileOpenPending) {
      // The file is being fetched. INT 21h went back by its two bytes, to be run again; here it is the call.
      emu.cpu.eip += SIZEOF_INT;
      return undefined;
    }
    const retAx = emu.cpu.reg[0] & 0xFFFF;
    const retDx = emu.cpu.reg[2] & 0xFFFF;
    return (retDx << 16) | retAx;
  }, 102);

  // --- Ordinal 105: GetExeVersion() — 0 bytes ---
  kernel.register('GetExeVersion', 0, () => 0x030A, 105);

  // --- Ordinal 131: GetDOSEnvironment() — 0 bytes ---
  // Returns a far pointer to a block of NUL-terminated strings ending in an empty one
  kernel.register('GetDOSEnvironment', 0, () => getEnvironmentSelector(emu, state) * TILE_SIZE, 131);

  // --- Ordinal 132: GetWinFlags() — 0 bytes ---
  kernel.register('GetWinFlags', 0, () => WIN_FLAGS, 132);

  // --- Ordinal 134: GetWindowsDirectory(ptr word) — 6 bytes (ptr+word) ---
  kernel.register('GetWindowsDirectory', 6, () => {
    const [lpBuffer, nSize] = emu.readPascalArgs16([4, 2]);
    const dir = 'C:\\WINDOWS';
    const buf = emu.resolveFarPtr(lpBuffer);
    return emu.memory.writeAnsi(buf, dir, nSize);
  }, 134);

  // --- Ordinal 135: GetSystemDirectory(ptr word) — 6 bytes (ptr+word) ---
  kernel.register('GetSystemDirectory', 6, () => {
    const [lpBuffer, nSize] = emu.readPascalArgs16([4, 2]);
    const dir = 'C:\\WINDOWS\\SYSTEM';
    const buf = emu.resolveFarPtr(lpBuffer);
    return emu.memory.writeAnsi(buf, dir, nSize);
  }, 135);

  // --- Ordinal 136: GetDriveType(nDrive) — 2 bytes (word) ---
  // Win16 return values: 0=unknown, 1=does not exist, 2=removable, 3=fixed, 4=remote
  // WINFILE checks type==0 to skip non-existent drives, so return 0 (not 1)
  kernel.register('GetDriveType', 2, () => {
    const nDrive = emu.readPascalArgs16([2])[0]; // 0=A, 1=B, 2=C, ...
    if (nDrive >= 2 && nDrive <= 4) return 3; // C:, D:, E: = DRIVE_FIXED
    return 0; // non-existent
  }, 136);

  // --- Ordinal 167: GetExpWinVer(word) — 2 bytes ---
  kernel.register('GetExpWinVer', 2, () => 0x030A, 167);
}
