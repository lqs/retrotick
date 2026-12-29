import type { Emulator } from '../../emulator';

// CRITICAL_SECTION: DebugInfo, LockCount, RecursionCount, OwningThread, LockSemaphore, SpinCount.
// The state lives in the program's own structure, as some look into it.
const DEBUG_INFO = 0, LOCK_COUNT = 4, RECURSION_COUNT = 8, OWNING_THREAD = 12, LOCK_SEMAPHORE = 16, SPIN_COUNT = 20;
const NO_DEBUG_INFO = 0xFFFFFFFF;
const UNLOCKED = 0xFFFFFFFF;

export function registerCriticalSections(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');
  const ntdll = emu.registerDll('NTDLL.DLL');
  /** Threads that wait for a section, by its address */
  const waiting = new Map<number, { thread: number; wake: () => void }[]>();
  const threadId = () => emu.currentThread?.id ?? 1;

  const initialize = (section: number): void => {
    emu.memory.writeU32(section + DEBUG_INFO, NO_DEBUG_INFO);
    emu.memory.writeU32(section + LOCK_COUNT, UNLOCKED);
    for (const field of [RECURSION_COUNT, OWNING_THREAD, LOCK_SEMAPHORE, SPIN_COUNT]) emu.memory.writeU32(section + field, 0);
  };
  const setOwner = (section: number, thread: number, recursion: number): void => {
    emu.memory.writeU32(section + OWNING_THREAD, thread);
    emu.memory.writeU32(section + RECURSION_COUNT, recursion);
    emu.memory.writeU32(section + LOCK_COUNT, recursion > 0 ? recursion - 1 : UNLOCKED);
  };
  const tryEnter = (section: number): boolean => {
    const owner = emu.memory.readU32(section + OWNING_THREAD);
    const thread = threadId();
    if (owner !== 0 && owner !== thread) return false;
    setOwner(section, thread, owner === thread ? emu.memory.readU32(section + RECURSION_COUNT) + 1 : 1);
    return true;
  };
  const enter = (section: number): number | undefined => {
    if (tryEnter(section)) return 0;
    const wake = emu.parkThen(() => 0, emu._currentThunkStackBytes);
    if (!wake) return 0; // inside a callback that nothing else can run beside
    const queue = waiting.get(section) ?? [];
    queue.push({ thread: threadId(), wake });
    waiting.set(section, queue);
    return undefined;
  };
  const leave = (section: number): number => {
    if (emu.memory.readU32(section + OWNING_THREAD) !== threadId()) return 0;
    const recursion = emu.memory.readU32(section + RECURSION_COUNT) - 1;
    if (recursion > 0) { setOwner(section, threadId(), recursion); return 0; }
    const next = waiting.get(section)?.shift();
    setOwner(section, next?.thread ?? 0, next ? 1 : 0);
    next?.wake();
    return 0;
  };

  // Windows CE programs have a different structure and only one thread here
  const reset = (result: number) => () => {
    if (!emu.isARM) initialize(emu.readArg(0));
    return result;
  };

  for (const [dll, prefix] of [[kernel32, ''], [ntdll, 'Rtl']] as const) {
    dll.register(`${prefix}InitializeCriticalSection`, 1, reset(0));
    dll.register(`${prefix}InitializeCriticalSectionAndSpinCount`, 2, reset(prefix ? 0 : 1));
    dll.register(`${prefix}EnterCriticalSection`, 1, () => emu.isARM ? 0 : enter(emu.readArg(0)));
    dll.register(`${prefix}TryEnterCriticalSection`, 1, () => emu.isARM || tryEnter(emu.readArg(0)) ? 1 : 0);
    dll.register(`${prefix}LeaveCriticalSection`, 1, () => emu.isARM ? 0 : leave(emu.readArg(0)));
    dll.register(`${prefix}DeleteCriticalSection`, 1, reset(0));
  }
  kernel32.register('InitializeCriticalSectionEx', 3, reset(1));

  // RTL_RESOURCE begins with a critical section. Readers exclude each other too, which
  // programs cannot tell apart from readers that take turns.
  ntdll.register('RtlInitializeResource', 1, () => { initialize(emu.readArg(0)); return 0; });
  ntdll.register('RtlDeleteResource', 1, () => 0);
  ntdll.register('RtlReleaseResource', 1, () => leave(emu.readArg(0)));
  for (const mode of ['Exclusive', 'Shared']) {
    ntdll.register(`RtlAcquireResource${mode}`, 2, () => {
      const section = emu.readArg(0), wait = emu.readArg(1);
      if (tryEnter(section)) return 1;
      if (!wait) return 0;
      const entered = enter(section);
      return entered === undefined ? undefined : 1;
    });
  }
}
