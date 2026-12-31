import type { Emulator } from '../../emulator';
import { INFINITE } from '../types';

const ERROR_TIMEOUT = 1460;
/** An SRWLOCK: whether somebody holds it, and above that how many share it */
const LOCKED = 1, SHARE = 0x10;
const CONDITION_VARIABLE_LOCKMODE_SHARED = 1;

/** INIT_ONCE: the state is in the low bits, the caller's context in the others */
const ONCE_FRESH = 0, ONCE_RUNNING = 1, ONCE_DONE = 2, ONCE_STATE = 3;
const INIT_ONCE_CHECK_ONLY = 1, INIT_ONCE_INIT_FAILED = 4;

interface Waiter { shared: boolean; wake: () => void }

/** Reader/writer locks, condition variables and one-time initialization */
export function registerSlimLocks(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL'), { memory } = emu;
  const queues = new Map<number, Waiter[]>();

  const tryLock = (lock: number, shared: boolean): boolean => {
    const state = memory.readU32(lock);
    if (state !== 0 && (!shared || state === LOCKED || queues.get(lock)?.length)) return false;
    memory.writeU32(lock, shared ? (state | LOCKED) + SHARE : LOCKED);
    return true;
  };
  /** Calls `wake` once the lock is held; false when it has to wait */
  const lockThen = (lock: number, shared: boolean, wake: () => void): boolean => {
    if (tryLock(lock, shared)) { wake(); return true; }
    queues.set(lock, [...queues.get(lock) ?? [], { shared, wake }]);
    return false;
  };
  const unlock = (lock: number): void => {
    const state = memory.readU32(lock);
    const left = state >= SHARE ? state - SHARE : 0;
    memory.writeU32(lock, left >= SHARE ? left : 0);
    const queue = queues.get(lock) ?? [];
    while (queue.length) {
      const next = queue.shift()!;
      queues.delete(lock); // so that one who waits can share the lock with others
      const locked = tryLock(lock, next.shared);
      if (!locked) queue.unshift(next);
      if (queue.length) queues.set(lock, queue);
      if (!locked) return;
      next.wake();
      if (!next.shared) return;
    }
  };

  for (const shared of [false, true]) {
    const mode = shared ? 'Shared' : 'Exclusive';
    kernel32.register(`AcquireSRWLock${mode}`, 1, () => {
      const lock = emu.readArg(0);
      if (tryLock(lock, shared)) return 0;
      const wake = emu.parkThen(() => 0, emu._currentThunkStackBytes);
      if (!wake) return 0; // inside a callback that nothing else can run beside
      lockThen(lock, shared, wake);
      return undefined;
    });
    kernel32.register(`TryAcquireSRWLock${mode}`, 1, () => (tryLock(emu.readArg(0), shared) ? 1 : 0));
    kernel32.register(`ReleaseSRWLock${mode}`, 1, () => { unlock(emu.readArg(0)); return 0; });
  }
  const clear = () => { memory.writeU32(emu.readArg(0), 0); return 0; };
  kernel32.register('InitializeSRWLock', 1, clear);
  kernel32.register('InitializeConditionVariable', 1, clear);

  const sleepers = new Map<number, (() => void)[]>();
  kernel32.register('SleepConditionVariableSRW', 4, () => { // (variable, lock, milliseconds, flags)
    const [variable, lock, timeout, flags] = [0, 1, 2, 3].map(i => emu.readArg(i)), shared = !!(flags & CONDITION_VARIABLE_LOCKMODE_SHARED);
    let result = 1;
    const wake = emu.parkThen(() => { if (!result) emu.lastError = ERROR_TIMEOUT; return result; }, emu._currentThunkStackBytes);
    if (!wake) return 1; // such a program checks its condition again
    let timer: ReturnType<typeof setTimeout> | undefined;
    const goOn = () => { clearTimeout(timer); lockThen(lock, shared, wake); };
    sleepers.set(variable, [...sleepers.get(variable) ?? [], goOn]);
    if (timeout !== INFINITE) timer = setTimeout(() => {
      sleepers.set(variable, (sleepers.get(variable) ?? []).filter(sleeper => sleeper !== goOn));
      result = 0;
      goOn();
    }, timeout);
    unlock(lock);
    return undefined;
  });
  const wakeSleepers = (count: number) => () => {
    const waiting = sleepers.get(emu.readArg(0)) ?? [];
    sleepers.set(emu.readArg(0), waiting.slice(count));
    waiting.slice(0, count).forEach(goOn => goOn());
    return 0;
  };
  kernel32.register('WakeConditionVariable', 1, wakeSleepers(1));
  kernel32.register('WakeAllConditionVariable', 1, wakeSleepers(Infinity));

  const beginners = new Map<number, (() => void)[]>();
  /** Starts the initialization, waits for the one that runs, or gives what a finished one left */
  const begin = (once: number, context: number, start: () => number | undefined, done: () => number, stackBytes: number): number | undefined => {
    const value = memory.readU32(once), state = value & ONCE_STATE;
    if (state === ONCE_DONE) {
      if (context) memory.writeU32(context, (value & ~ONCE_STATE) >>> 0);
      return done();
    }
    if (state === ONCE_FRESH) { memory.writeU32(once, ONCE_RUNNING); return start(); }
    const wake = emu.parkThen(() => begin(once, context, start, done, stackBytes), stackBytes);
    if (!wake) return 0;
    beginners.set(once, [...beginners.get(once) ?? [], wake]);
    return undefined;
  };
  const complete = (once: number, failed: boolean, context: number): void => {
    memory.writeU32(once, failed ? ONCE_FRESH : ((context & ~ONCE_STATE) | ONCE_DONE) >>> 0);
    const waiting = beginners.get(once) ?? [];
    beginners.delete(once);
    waiting.forEach(wake => wake());
  };
  kernel32.register('InitOnceInitialize', 1, clear);
  kernel32.register('InitOnceBeginInitialize', 4, () => { // (once, flags, pending, context)
    const [once, flags, pending, context] = [0, 1, 2, 3].map(i => emu.readArg(i));
    if (flags & INIT_ONCE_CHECK_ONLY && (memory.readU32(once) & ONCE_STATE) !== ONCE_DONE) return 0;
    const answer = (value: number) => () => { memory.writeU32(pending, value); return 1; };
    return begin(once, context, answer(1), answer(0), emu._currentThunkStackBytes);
  });
  kernel32.register('InitOnceComplete', 3, () => { // (once, flags, context)
    complete(emu.readArg(0), !!(emu.readArg(1) & INIT_ONCE_INIT_FAILED), emu.readArg(2));
    return 1;
  });
  kernel32.register('InitOnceExecuteOnce', 4, () => { // (once, function, parameter, context)
    const [once, callback, parameter, context] = [0, 1, 2, 3].map(i => emu.readArg(i));
    return begin(once, context, () => emu.tailCall(callback, [once, parameter, context], succeeded => {
      complete(once, !succeeded, context ? memory.readU32(context) : 0);
      return succeeded ? 1 : 0;
    }), () => 1, emu._currentThunkStackBytes);
  });
}
