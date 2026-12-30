import type { Emulator, Win16Module } from '../../emulator';

const FIXED_ARGS = 12; // CallProc32W: procedure, which arguments are pointers, number of arguments
const PARAM_SIZE = 4;
const LIBRARY = 0x77E80000; // where NT keeps KERNEL32
const LIBRARY_NAME = 'KERNEL32';

/** The Win32 functions that 16-bit programs can reach; pointers among the arguments are linear here */
function win32Functions(emu: Emulator): Record<string, (args: number[]) => number> {
  return {
    GetVersion: () => {
      const { major, minor, build } = emu.windowsVersion;
      return (build << 16) | (minor << 8) | major;
    },
    GetVersionExA: ([info]) => {
      const { major, minor, build, platformId } = emu.windowsVersion;
      if (!info) return 0;
      [major, minor, build, platformId].forEach((value, i) => emu.memory.writeU32(info + 4 + i * 4, value));
      emu.memory.writeU8(info + 20, 0); // szCSDVersion
      return 1;
    },
  };
}

/** Generic thunks: how 16-bit programs call Win32 functions on NT */
export function registerGenericThunks(kernel: Win16Module, emu: Emulator): void {
  const functions = win32Functions(emu);
  const names = Object.keys(functions);

  kernel.register('LoadLibraryEx32W', 12, () => { // (name, file, flags)
    const name = emu.memory.readCString(emu.readArg16FarPtr(8)).replace(/^.*\\/, '').replace(/\.dll$/i, '');
    return name.toUpperCase() === LIBRARY_NAME ? LIBRARY : 0;
  }, 513);
  kernel.register('FreeLibrary32W', 4, () => 1, 514);
  kernel.register('GetProcAddress32W', 8, () => { // (library, name)
    return names.indexOf(emu.memory.readCString(emu.readArg16FarPtr(0))) + 1;
  }, 515);
  kernel.register('GetVDMPointer32W', 6, () => emu.readArg16FarPtr(2), 516); // (pointer, protectedMode)
  kernel.register('CallProc32W', FIXED_ARGS, () => { // (arguments..., procedure, pointers, count)
    const count = emu.readArg16DWord(0), pointers = emu.readArg16DWord(4), procedure = emu.readArg16DWord(8);
    // The last argument is the nearest, and bit 0 tells whether it is a pointer
    const args = Array.from({ length: count }, (_, i) => {
      const offset = FIXED_ARGS + i * PARAM_SIZE;
      return pointers & (1 << i) ? emu.readArg16FarPtr(offset) : emu.readArg16DWord(offset);
    }).reverse();
    // It removes as many arguments as it was given
    for (const thunk of emu.thunkToApi.values()) {
      if (thunk.dll === 'KERNEL' && thunk.name === 'ord_517') thunk.stackBytes = FIXED_ARGS + count * PARAM_SIZE;
    }
    return functions[names[procedure - 1]]?.(args) ?? 0;
  }, 517);
}
