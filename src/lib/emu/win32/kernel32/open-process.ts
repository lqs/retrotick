import type { Emulator } from '../../emulator';
import { listProcesses, programWithId, terminateProgram } from '../../process-registry';
import type { KernelRuntime } from '../../v86/kernel-runtime';
import { ERROR_ACCESS_DENIED, ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER, ERROR_NO_MORE_FILES } from '../types';
import { saveOpenFiles } from './file-mapping';

const CURRENT_PROCESS = 0xFFFFFFFF, CURRENT_THREAD = 0xFFFFFFFE, INVALID_HANDLE = 0xFFFFFFFF, STILL_ACTIVE = 259;
const FILETIME_PER_MS = 10000n, FILETIME_EPOCH_MS = 11644473600000;
const NORMAL_PRIORITY_CLASS = 0x20, PRIORITY_CLASSES = [0x20, 0x40, 0x80, 0x100, 0x4000, 0x8000];
const TH32CS_SNAPPROCESS = 0x2, TH32CS_SNAPTHREAD = 0x4, TH32CS_SNAPMODULE = 0x8;
const MAX_PATH = 260, MAX_MODULE_NAME = 256;

/** What a process handle refers to; `childExited` and `childExitCode` are what waits look at */
interface ProcessObject { kpid?: number; processId?: number; childExited?: boolean; childExitCode?: number; program?: Emulator }

/** A process that was opened by its id */
class OpenedProcess implements ProcessObject {
  constructor(readonly program: Emulator, readonly processId: number) {}
  get childExited(): boolean { return this.program.halted; }
  get childExitCode(): number { return this.program.exitCode; }
}

const priorities = new WeakMap<Emulator, number>();

/** The program behind a process handle, also after it has ended */
export function programOf(emu: Emulator, handle: number): Emulator | undefined {
  if (handle === CURRENT_PROCESS) return emu;
  if (emu.handles.getType(handle) !== 'process') return undefined;
  const process = emu.handles.get<ProcessObject>(handle)!;
  return process.program ?? programWithId(emu, process.processId ?? process.kpid ?? -1);
}

export interface ModuleEntry { base: number; size: number; path: string; entry: number }
/** The program itself, then its libraries */
export function modulesOf(program: Emulator): ModuleEntry[] {
  const main = { base: program.pe?.imageBase ?? 0, size: program.pe?.sizeOfImage ?? 0, path: program.exePath, entry: program.pe?.entryPoint ?? 0 };
  return [main, ...[...program.loadedModules].map(([name, { path, base, sizeOfImage }]) => ({ base, size: sizeOfImage ?? 0, path: path ?? `C:\\WINDOWS\\system32\\${name}`, entry: 0 }))];
}
export const fileName = (path: string): string => path.slice(path.lastIndexOf('\\') + 1);

export function writeFileTime(emu: Emulator, address: number, ms: number): void {
  if (!address) return;
  const time = BigInt(Math.floor(ms)) * FILETIME_PER_MS;
  emu.memory.writeU32(address, Number(time & 0xFFFFFFFFn));
  emu.memory.writeU32(address + 4, Number(time >> 32n));
}

export function registerOpenProcess(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');
  const fail = (error: number): number => { emu.lastError = error; return 0; };
  /** Handlers whose first argument is a process */
  const forProcess = (name: string, count: number, handler: (program: Emulator) => number): void =>
    kernel32.register(name, count, () => {
      const program = programOf(emu, emu.readArg(0));
      return program ? handler(program) : fail(ERROR_INVALID_HANDLE);
    });

  kernel32.register('OpenProcess', 3, () => { // (access, inherit, id)
    const id = emu.readArg(2), program = programWithId(emu, id);
    return program ? emu.handles.alloc('process', new OpenedProcess(program, id)) : fail(ERROR_INVALID_PARAMETER);
  });

  kernel32.register('TerminateProcess', 2, () => {
    const handle = emu.readArg(0), exitCode = emu.readArg(1), program = programOf(emu, handle);
    if (program === emu) {
      saveOpenFiles(emu);
      emu.exitCode = exitCode;
      emu.exitedNormally = true;
      emu.halted = true;
      return 1;
    }
    if (!program) return fail(emu.handles.getType(handle) === 'process' ? ERROR_ACCESS_DENIED : ERROR_INVALID_HANDLE);
    return terminateProgram(program, exitCode) ? 1 : fail(ERROR_ACCESS_DENIED);
  });

  kernel32.register('GetExitCodeProcess', 2, () => {
    const handle = emu.readArg(0), out = emu.readArg(1);
    if (handle !== CURRENT_PROCESS && emu.handles.getType(handle) !== 'process') return fail(ERROR_INVALID_HANDLE);
    const process = emu.handles.get<ProcessObject>(handle);
    const thread = process?.kpid === undefined ? undefined : (emu._v86Runtime as KernelRuntime).procByPid(process.kpid);
    const ended = handle !== CURRENT_PROCESS && (thread ? thread.state === 'zombie' : process!.childExited);
    if (out) emu.memory.writeU32(out, ended ? thread?.exitCode ?? process!.childExitCode ?? 0 : STILL_ACTIVE);
    return 1;
  });
  kernel32.register('GetProcessId', 1, () => {
    const handle = emu.readArg(0), process = emu.handles.getType(handle) === 'process' ? emu.handles.get<ProcessObject>(handle) : null;
    return process?.processId ?? process?.kpid ?? programOf(emu, handle)?.pid ?? fail(ERROR_INVALID_HANDLE);
  });
  kernel32.register('ProcessIdToSessionId', 2, () => {
    if (!programWithId(emu, emu.readArg(0))) return fail(ERROR_INVALID_PARAMETER);
    emu.memory.writeU32(emu.readArg(1), 0);
    return 1;
  });

  forProcess('GetPriorityClass', 1, program => priorities.get(program) ?? NORMAL_PRIORITY_CLASS);
  forProcess('SetPriorityClass', 2, program => {
    if (!PRIORITY_CLASSES.includes(emu.readArg(1))) return fail(ERROR_INVALID_PARAMETER);
    priorities.set(program, emu.readArg(1));
    return 1;
  });
  forProcess('GetProcessHandleCount', 2, program => { emu.memory.writeU32(emu.readArg(1), program.handles.size()); return 1; });

  /** Creation, exit, kernel and user time go to the arguments from the second one on */
  const writeTimes = (started: number, used: number): number => {
    writeFileTime(emu, emu.readArg(1), started + FILETIME_EPOCH_MS);
    writeFileTime(emu, emu.readArg(2), 0);
    writeFileTime(emu, emu.readArg(3), 0);
    writeFileTime(emu, emu.readArg(4), used);
    return 1;
  };
  forProcess('GetProcessTimes', 5, program => writeTimes(program.startedAt, program.cpuTimeMs));
  kernel32.register('GetThreadTimes', 5, () => {
    const kernel = emu._v86Runtime as KernelRuntime, handle = emu.readArg(0), tid = emu.handles.get<{ ktid?: number }>(handle)?.ktid;
    const thread = handle === CURRENT_THREAD ? kernel.current : tid === undefined ? null : kernel.procByTid(tid);
    if (!thread && emu.handles.getType(handle) !== 'thread') return fail(ERROR_INVALID_HANDLE);
    kernel.cpuTimes(); // up to now
    return writeTimes(emu.startedAt, thread?.cpuMs ?? 0);
  });

  // --- Snapshots ---

  type Write = (address: number, wide: boolean) => void;
  interface Snapshot { processes: Write[]; threads: Write[]; modules: Write[]; next: Record<'processes' | 'threads' | 'modules', number> }

  const writeText = (address: number, text: string, limit: number, wide: boolean): void => {
    if (wide) emu.memory.writeUTF16String(address, text.slice(0, limit - 1)); else emu.memory.writeCString(address, text.slice(0, limit - 1));
  };
  /** Numbers after the size of the structure, which the caller has set */
  const writeNumbers = (address: number, values: number[]) => values.forEach((value, i) => emu.memory.writeU32(address + 4 + i * 4, value));

  kernel32.register('CreateToolhelp32Snapshot', 2, () => { // (flags, process)
    const flags = emu.readArg(0), id = emu.readArg(1), all = listProcesses(emu);
    const program = id ? programWithId(emu, id) : emu;
    if (flags & TH32CS_SNAPMODULE && !program) { emu.lastError = ERROR_INVALID_PARAMETER; return INVALID_HANDLE; }
    const snapshot: Snapshot = { processes: [], threads: [], modules: [], next: { processes: 0, threads: 0, modules: 0 } };
    if (flags & TH32CS_SNAPPROCESS) {
      snapshot.processes = all.map(({ pid, parentPid, threads, basePriority, name }) => (address, wide) => {
        writeNumbers(address, [0, pid, 0, 0, threads.length, parentPid, basePriority, 0]);
        writeText(address + 36, name, MAX_PATH, wide);
      });
    }
    if (flags & TH32CS_SNAPTHREAD) {
      snapshot.threads = all.flatMap(({ pid, threads, basePriority }) => threads.map(({ tid }): Write => address => writeNumbers(address, [0, tid, pid, basePriority, 0, 0])));
    }
    if (flags & TH32CS_SNAPMODULE) {
      snapshot.modules = modulesOf(program!).map(({ base, size, path }) => (address, wide) => {
        writeNumbers(address, [1, program!.pid, 1, 1, base, size, base]);
        writeText(address + 32, fileName(path), MAX_MODULE_NAME, wide);
        writeText(address + 32 + MAX_MODULE_NAME * (wide ? 2 : 1), path, MAX_PATH, wide);
      });
    }
    return emu.handles.alloc('snapshot', snapshot);
  });
  const walk = (name: string, kind: keyof Snapshot['next'], first: boolean, wide: boolean): void => kernel32.register(name, 2, () => {
    if (emu.handles.getType(emu.readArg(0)) !== 'snapshot') return fail(ERROR_INVALID_HANDLE);
    const snapshot = emu.handles.get<Snapshot>(emu.readArg(0))!;
    if (first) snapshot.next[kind] = 0;
    const write = snapshot[kind][snapshot.next[kind]++];
    if (!write) return fail(ERROR_NO_MORE_FILES);
    write(emu.readArg(1), wide);
    return 1;
  });
  for (const [step, first] of [['First', true], ['Next', false]] as const) {
    for (const suffix of ['', 'W']) {
      walk(`Process32${step}${suffix}`, 'processes', first, suffix === 'W');
      walk(`Module32${step}${suffix}`, 'modules', first, suffix === 'W');
    }
    walk(`Thread32${step}`, 'threads', first, false);
    // The heaps are not kept in lists that could be shown
    kernel32.register(`Heap32List${step}`, 2, () => fail(ERROR_NO_MORE_FILES));
  }
  kernel32.register('Heap32First', 3, () => fail(ERROR_NO_MORE_FILES));
  kernel32.register('Heap32Next', 1, () => fail(ERROR_NO_MORE_FILES));
}
