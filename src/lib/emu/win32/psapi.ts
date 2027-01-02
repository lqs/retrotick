import type { Emulator } from '../emulator';
import { idleProcess } from './system-information';
import { listProcesses } from '../process-registry';
import { fileName, modulesOf, programOf, type ModuleEntry } from './kernel32/open-process';
import { ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_HANDLE } from './types';

const PROCESS_MEMORY_COUNTERS_SIZE = 40, MODULEINFO_SIZE = 12;

export function registerPsapi(emu: Emulator): void {
  const psapi = emu.registerDll('PSAPI.DLL');
  const fail = (error: number): number => { emu.lastError = error; return 0; };
  const program = () => programOf(emu, emu.readArg(0));

  /** As many numbers as fit, and the bytes of all of them */
  const writeList = (values: number[], buffer: number, size: number, needed: number): void => {
    values.slice(0, size >>> 2).forEach((value, i) => emu.memory.writeU32(buffer + i * 4, value));
    emu.memory.writeU32(needed, values.length * 4);
  };
  psapi.register('EnumProcesses', 3, () => { // (ids, size, returned)
    const ids = [idleProcess(emu), ...listProcesses(emu)].map(({ pid }) => pid), room = emu.readArg(1) >>> 2;
    writeList(ids.slice(0, room), emu.readArg(0), emu.readArg(1), emu.readArg(2));
    return 1;
  });
  psapi.register('EnumProcessModules', 4, () => { // (process, modules, size, needed)
    const of = program();
    if (!of) return fail(ERROR_INVALID_HANDLE);
    writeList(modulesOf(of).map(({ base }) => base), emu.readArg(1), emu.readArg(2), emu.readArg(3));
    return 1;
  });

  /** The module of the second argument; the program itself for 0 */
  const module = (): ModuleEntry | undefined => {
    const of = program(), base = emu.readArg(1);
    return of && modulesOf(of).find((entry, i) => (base ? entry.base === base : i === 0));
  };
  for (const suffix of ['A', 'W']) {
    const give = (text: string | undefined, buffer: number, size: number): number => {
      if (text === undefined || !size) return fail(ERROR_INVALID_HANDLE);
      const shown = text.slice(0, size - 1);
      if (suffix === 'W') emu.memory.writeUTF16String(buffer, shown); else emu.memory.writeCString(buffer, shown);
      return shown.length;
    };
    psapi.register(`GetModuleBaseName${suffix}`, 4, () => { const found = module(); return give(found && fileName(found.path), emu.readArg(2), emu.readArg(3)); });
    psapi.register(`GetModuleFileNameEx${suffix}`, 4, () => give(module()?.path, emu.readArg(2), emu.readArg(3)));
    psapi.register(`GetProcessImageFileName${suffix}`, 3, () => give(program()?.exePath.replace(/^([A-Z]):/i, '\\Device\\Harddisk$1'), emu.readArg(1), emu.readArg(2)));
  }
  psapi.register('GetModuleInformation', 4, () => { // (process, module, info, size)
    const found = module(), info = emu.readArg(2);
    if (!found) return fail(ERROR_INVALID_HANDLE);
    if (emu.readArg(3) < MODULEINFO_SIZE) return fail(ERROR_INSUFFICIENT_BUFFER);
    [found.base, found.size, found.entry].forEach((value, i) => emu.memory.writeU32(info + i * 4, value));
    return 1;
  });

  psapi.register('GetProcessMemoryInfo', 3, () => { // (process, counters, size)
    const of = program(), counters = emu.readArg(1);
    if (!of) return fail(ERROR_INVALID_HANDLE);
    if (emu.readArg(2) < PROCESS_MEMORY_COUNTERS_SIZE) return fail(ERROR_INSUFFICIENT_BUFFER);
    const used = listProcesses(emu).find(({ pid }) => pid === of.pid)?.workingSetSize ?? 0;
    // PageFaultCount, peak and present working set, quotas of the paged and nonpaged pools, peak and present page file
    [PROCESS_MEMORY_COUNTERS_SIZE, 0, used, used, 0, 0, 0, 0, used, used].forEach((value, i) => emu.memory.writeU32(counters + i * 4, value));
    return 1;
  });
  psapi.register('EmptyWorkingSet', 1, () => (program() ? 1 : fail(ERROR_INVALID_HANDLE)));
}
