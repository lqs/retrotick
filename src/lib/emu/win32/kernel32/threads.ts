import type { DllStart, Emulator } from '../../emulator';
import type { KernelRuntime } from '../../v86/kernel-runtime';

const DLL_THREAD_ATTACH = 2;
const DLL_THREAD_DETACH = 3;
const CREATE_SUSPENDED = 0x00000004;
const DEFAULT_STACK_SIZE = 0x100000;

export function registerThreads(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');
  const kernel = () => emu._v86Runtime as KernelRuntime;

  /** Call the DllMain functions of `libraries` one after the other, then go on with `done` */
  function tellLibraries(libraries: DllStart[], reason: number, done: () => number | undefined): number | undefined {
    const [first, ...rest] = libraries;
    if (!first) return done();
    return emu.tailCall(first.entryVA, [first.hModule, reason, 0], () => tellLibraries(rest, reason, done));
  }
  const listeners = () => emu.startedLibraries.filter(library => !emu.quietLibraries.has(library.hModule));

  /** End the current thread after the libraries have heard of it */
  const endThread = (exitCode: number) => tellLibraries(listeners().reverse(), DLL_THREAD_DETACH, () => {
    kernel().requestThreadExit(exitCode);
    return undefined;
  });

  /** Where the new threads begin, by thread id */
  const starts = new Map<number, { entry: number; param: number }>();
  let firstCode = 0;
  /** Every thread starts here: the libraries hear of it before its own function runs */
  const runThread = (): number | undefined => {
    const tid = kernel().current!.tid;
    const { entry, param } = starts.get(tid)!;
    starts.delete(tid);
    return tellLibraries(listeners(), DLL_THREAD_ATTACH, () => emu.tailCall(entry, [param], endThread));
  };

  kernel32.register('CreateThread', 6, () => { // (attributes, stackSize, start, param, flags, idPtr)
    return start(emu.readArg(2), emu.readArg(3), emu.readArg(1), emu.readArg(4), emu.readArg(5));
  });
  const start = (entry: number, param: number, stackSize: number, flags = 0, idPtr = 0): number => {
    firstCode ||= emu._kernelMakeComThunk!('thread start', 4, runThread);
    const thread = kernel().createThread(kernel().current!, firstCode, param, stackSize || DEFAULT_STACK_SIZE,
      (flags & CREATE_SUSPENDED) !== 0);
    starts.set(thread.tid, { entry, param });
    if (idPtr) emu.memory.writeU32(idPtr, thread.tid);
    console.log(`[THREAD] CreateThread tid=${thread.tid} start=0x${entry.toString(16)} param=0x${param.toString(16)}`);
    return emu.handles.alloc('thread', { ktid: thread.tid });
  };
  emu.startThread = start;
  emu.endThread = endThread;

  kernel32.register('ExitThread', 1, () => endThread(emu.readArg(0)));
  kernel32.register('FreeLibraryAndExitThread', 2, () => endThread(emu.readArg(1)));

  kernel32.register('DisableThreadLibraryCalls', 1, () => {
    emu.quietLibraries.add(emu.readArg(0));
    return 1;
  });

  /** Returns the previous suspend count */
  const setThreadSuspended = (suspended: boolean): number => {
    const tid = emu.handles.get<{ ktid?: number }>(emu.readArg(0))?.ktid;
    const thread = tid === undefined ? undefined : kernel().procByTid(tid);
    return thread && kernel().setSuspended(thread, suspended) ? 1 : 0;
  };
  kernel32.register('ResumeThread', 1, () => setThreadSuspended(false));
  kernel32.register('SuspendThread', 1, () => setThreadSuspended(true));
}
