import type { Emulator } from './emulator';
import { Session } from './session';
import { WS_CHILD } from './win32/types';
import type { WindowInfo } from './win32/user32/types';
import type { KernelRuntime, KProc } from './v86/kernel-runtime';

const FIRST_PID = 100, PID_STEP = 4; // as Windows numbers them
const PRIORITY_NORMAL = 8;
/** Windows of Win16 programs have short handles, which are the same in several programs: others know them by these */
const WIN16_WINDOWS = 0x40000000, WIN16_WINDOWS_END = 0x80000000;

export interface ThreadEntry { tid: number; cpuMs: number; waiting: boolean }
export interface ProcessEntry {
  pid: number;
  parentPid: number;
  name: string;
  path: string;
  threads: ThreadEntry[];
  basePriority: number;
  handleCount: number;
  workingSetSize: number; // bytes
  cpuMs: number;
  startedAt: number; // Date.now()
}

const kernelOf = (emu: Emulator): KernelRuntime | null => emu._v86Runtime as KernelRuntime | null;
const threadsOf = (emu: Emulator): KProc[] => kernelOf(emu)?.procs.filter(thread => thread.emu === emu) ?? [];

function describe(emu: Emulator): ProcessEntry {
  const kernelThreads = threadsOf(emu).filter(({ state }) => state !== 'zombie');
  const image = emu.pe?.sizeOfImage ?? 0;
  return {
    pid: emu.pid,
    parentPid: emu.parentPid,
    name: emu.exeName.replace(/^.*[\\/]/, ''),
    path: emu.exePath,
    threads: kernelThreads.length
      ? kernelThreads.map(({ tid, cpuMs, state }) => ({ tid, cpuMs, waiting: state === 'blocked' }))
      : [{ tid: emu.pid + 1, cpuMs: emu.cpuTimeMs, waiting: emu.waitingForMessage }],
    basePriority: PRIORITY_NORMAL,
    handleCount: emu.handles.size(),
    workingSetSize: image + (emu.heapPtr - emu.heapBase + emu.virtualPtr - emu.virtualBase || 0),
    cpuMs: emu.cpuTimeMs,
    startedAt: emu.startedAt,
  };
}

/** The programs that run on the desktop */
export class ProcessRegistry {
  /** What the programs share */
  readonly session = new Session();
  private nextPid = FIRST_PID;
  private emulators = new Map<number, Emulator>();
  private readonly startedAt = performance.now();
  /** Time used by programs that have ended */
  private endedMs = 0;
  private idleMs = 0;

  /** A process id for a program that is about to start */
  reserve(): number { return (this.nextPid += PID_STEP) - PID_STEP; }

  register(emu: Emulator, exeName: string): number {
    const pid = this.reserve();
    emu.pid = pid;
    emu.exeName = exeName;
    if (!emu.exePath) {
      const name = exeName.replaceAll('/', '\\');
      if (name.includes('\\')) {
        emu.exePath = /^[A-Za-z]:/.test(name) ? name : 'D:\\' + name;
      } else {
        const cwd = emu.currentDirs.get('D') || 'D:\\';
        emu.exePath = cwd.endsWith('\\') ? cwd + name : cwd + '\\' + name;
      }
    }
    this.emulators.set(pid, emu);
    emu.session = this.session;
    return pid;
  }

  /** Give a program that has not been loaded yet the id that its parent knows */
  renumber(emu: Emulator, pid: number): void {
    this.emulators.delete(emu.pid);
    emu.pid = pid;
    this.emulators.set(pid, emu);
  }

  unregister(pid: number): void {
    const emu = this.emulators.get(pid);
    if (!emu) return;
    this.endedMs += emu.cpuTimeMs;
    this.emulators.delete(pid);
    this.session.remove(emu);
    this.session.objectsChanged();
  }

  /** Programs that have not ended; those of consoles may be there although they have */
  private running(): Emulator[] { return [...this.emulators.values()].filter(emu => !emu.halted); }

  /** Milliseconds that the computer was idle and busy */
  times(): { idle: number; busy: number } {
    const busy = [...this.emulators.values()].reduce((sum, emu) => sum + emu.cpuTimeMs, this.endedMs);
    // It never goes back, although programs that run at the same time may use more than there is
    this.idleMs = Math.max(this.idleMs, performance.now() - this.startedAt - busy);
    return { idle: this.idleMs, busy };
  }

  /** The program with this id */
  find(pid: number): Emulator | undefined { return this.running().find(emu => emu.pid === pid); }

  programs(): Emulator[] { return this.running(); }

  /** The first top-level window of the programs other than `caller` that `matches` */
  findWindow(caller: Emulator, matches: (wnd: WindowInfo) => boolean): { emu: Emulator; hwnd: number } | null {
    for (const emu of this.emulators.values()) {
      if (emu === caller) continue;
      const found = topLevelWindows(emu).find(([, wnd]) => matches(wnd));
      if (found) return { emu, hwnd: found[0] };
    }
    return null;
  }

  /** The top-level windows of Win16 programs, by the handles that other programs know */
  win16Windows(): number[] {
    return this.running().filter(({ isNE }) => isNE).flatMap(emu =>
      topLevelWindows(emu).map(([hwnd]) => WIN16_WINDOWS + (emu.pid / PID_STEP) * 0x10000 + hwnd));
  }
  win16Window(handle: number): { emu: Emulator; wnd: WindowInfo } | null {
    if (handle < WIN16_WINDOWS || handle >= WIN16_WINDOWS_END) return null;
    const emu = this.find(((handle - WIN16_WINDOWS) >>> 16) * PID_STEP), hwnd = handle & 0xFFFF;
    const wnd = emu?.isNE && emu.handles.getType(hwnd) === 'window' ? emu.handles.get<WindowInfo>(hwnd) : null;
    return wnd ? { emu: emu!, wnd } : null;
  }
}

const topLevelWindows = (emu: Emulator): [number, WindowInfo][] =>
  emu.handles.findByType<WindowInfo>('window').filter(([, wnd]) => !(wnd.style & WS_CHILD));

/** All programs that run, those on the kernel of `emu` included */
function allPrograms(emu: Emulator): Emulator[] {
  const onKernel = (kernelOf(emu)?.procs ?? []).filter(({ state }) => state !== 'zombie').map(thread => thread.emu as Emulator).filter(Boolean);
  return [...new Set([...emu.processRegistry?.programs() ?? [], ...onKernel, emu])];
}

export const listProcesses = (emu: Emulator): ProcessEntry[] => allPrograms(emu).map(describe).sort((a, b) => a.pid - b.pid);

export const programWithId = (emu: Emulator, pid: number): Emulator | undefined => allPrograms(emu).find(program => program.pid === pid);

/** Milliseconds that the computer was idle and busy since it started */
export const systemTimes = (emu: Emulator): { idle: number; busy: number } =>
  emu.processRegistry?.times() ?? kernelOf(emu)?.cpuTimes() ?? { idle: performance.now(), busy: 0 };

/** Milliseconds that a Win32 program has used, all its threads together */
export const kernelTimeOf = (emu: Emulator): number => {
  kernelOf(emu)?.cpuTimes(); // up to now
  return threadsOf(emu).reduce((sum, { cpuMs }) => sum + cpuMs, 0);
};

/** End a program at once, whatever it is doing */
export function terminateProgram(program: Emulator, exitCode: number): boolean {
  if (program.halted) return false;
  program.endedFromOutside = true;
  const thread = threadsOf(program).find(({ state }) => state !== 'zombie');
  if (thread) {
    const ended = kernelOf(program)!.terminateProcess(thread.pid, exitCode);
    program.halted = true;
    return ended;
  }
  program.exitCode = exitCode;
  program.exitedNormally = true;
  program.stop();
  program.onExit?.();
  return true;
}
