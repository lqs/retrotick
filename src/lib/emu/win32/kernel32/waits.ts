import { INFINITE, WAIT_TIMEOUT } from '../types';
import type { Emulator } from '../../emulator';
import { emuCompleteThunk } from '../../emu-exec';
import type { KernelRuntime } from '../../v86/kernel-runtime';
import { ERROR_ALREADY_EXISTS, ERROR_FILE_NOT_FOUND, ERROR_INVALID_HANDLE } from '../types';

const STD_INPUT_HANDLE = 0xFFFFFFF6;
const WAIT_OBJECT_0 = 0;
const NAMED_TYPES = ['event', 'mutex', 'semaphore'];

/** State of the objects that threads can wait for, whatever their type */
interface Waitable {
  name?: string;                                        // event, mutex or semaphore that others can open
  signaled?: boolean; manualReset?: boolean;            // event
  owner?: number; recursion?: number;                   // mutex; owner 0 means free
  count?: number; maximum?: number;                     // semaphore
  ktid?: number;                                        // thread
  kpid?: number;                                        // process on the same kernel
  childExited?: boolean;                                // process with an emulator of its own
}

interface Wait { objects: (Waitable | null)[]; all: boolean; thread: number; done: (result: number) => void }

export function registerWaits(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');
  const waits: Wait[] = [];
  const kernel = () => emu._v86Runtime as KernelRuntime | null;
  /** Different in every program, as they share objects */
  const threadId = () => emu.pid * 0x10000 + (emu.currentThread?.id ?? 1);
  const get = (handle: number) => emu.handles.get<Waitable>(handle);

  const isReady = (object: Waitable | null, thread: number): boolean => {
    if (!object) return true;
    if (object.signaled !== undefined) return object.signaled;
    if (object.owner !== undefined) return object.owner === 0 || object.owner === thread;
    if (object.count !== undefined) return object.count > 0;
    if (object.ktid !== undefined) return (kernel()?.procByTid(object.ktid)?.state ?? 'zombie') === 'zombie';
    if (object.kpid !== undefined) return (kernel()?.procByPid(object.kpid)?.state ?? 'zombie') === 'zombie';
    if (object.childExited !== undefined) return object.childExited;
    return true;
  };
  /** Side effect of a wait that succeeded */
  const take = (object: Waitable | null, thread: number): void => {
    if (!object) return;
    if (object.signaled !== undefined) { if (!object.manualReset) object.signaled = false; }
    else if (object.owner !== undefined) { object.owner = thread; object.recursion = (object.recursion ?? 0) + 1; }
    else if (object.count !== undefined) object.count--;
  };
  const poll = ({ objects, all, thread }: Pick<Wait, 'objects' | 'all' | 'thread'>): number => {
    if (all) {
      if (!objects.every(object => isReady(object, thread))) return WAIT_TIMEOUT;
      objects.forEach(object => take(object, thread));
      return WAIT_OBJECT_0;
    }
    const index = objects.findIndex(object => isReady(object, thread));
    if (index < 0) return WAIT_TIMEOUT;
    take(objects[index], thread);
    return WAIT_OBJECT_0 + index;
  };
  /** Let everybody go on whose wait is over, in order of arrival */
  const update = (): void => {
    for (const wait of [...waits]) {
      const result = poll(wait);
      if (result === WAIT_TIMEOUT) continue;
      waits.splice(waits.indexOf(wait), 1);
      wait.done(result);
    }
  };
  emu._waitObjectsChanged = () => { emu.session.exchange(emu); update(); };
  /** The same for the threads of all programs */
  const changed = (object: Waitable): void => {
    if (object.name) { emu.session.exchange(emu); emu.session.objectsChanged(); }
    update();
  };

  /** `hasInput`: whether a message is there, which also ends the wait, with the number of handles as the result */
  const waitFor = (handles: number[], all: boolean, timeout: number, hasInput?: () => boolean): number | undefined => {
    const request = { objects: handles.map(get), all, thread: threadId() };
    if (request.objects.some(object => object?.name)) emu.session.exchange(emu);
    let result = poll(request);
    if (result === WAIT_TIMEOUT && hasInput?.()) return handles.length;
    if (result !== WAIT_TIMEOUT || timeout === 0) return result;
    const wake = emu.parkThen(() => {
      if (hasInput) emu._onMessageAvailable = null;
      return result;
    }, emu._currentThunkStackBytes);
    // Inside a callback that nothing else can run beside, the wait would never end
    if (!wake) return timeout === INFINITE ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait: Wait = { ...request, done: value => { clearTimeout(timer); result = value; wake(); } };
    waits.push(wait);
    if (hasInput) {
      emu._onMessageAvailable = () => {
        waits.splice(waits.indexOf(wait), 1);
        wait.done(handles.length);
      };
    }
    if (timeout !== INFINITE) {
      timer = setTimeout(() => {
        waits.splice(waits.indexOf(wait), 1);
        wait.done(WAIT_TIMEOUT);
      }, timeout);
    }
    return undefined;
  };

  emu._waitForInput = waitFor;

  const waitForSingleObject = () => {
    const handle = emu.readArg(0);
    const timeout = emu.readArg(1) >>> 0;
    const stackBytes = emu._currentThunkStackBytes;
    if (handle === STD_INPUT_HANDLE && emu.consoleInputBuffer.length === 0) {
      emu.waitingForMessage = true;
      emu._consoleInputResume = { stackBytes, completer: emuCompleteThunk };
      return undefined;
    }
    const object = get(handle);
    if (timeout !== 0 && object && !isReady(object, threadId())) {
      if (object.kpid !== undefined) {
        emu.waitingForMessage = true;
        kernel()!.waitForProcess(kernel()!.procByPid(object.kpid)!);
        return undefined;
      }
    }
    return waitFor([handle], false, timeout);
  };
  const waitForMultipleObjects = () => {
    const count = emu.readArg(0), handles = emu.readArg(1);
    return waitFor(Array.from({ length: count }, (_, i) => emu.memory.readU32(handles + i * 4)), !!emu.readArg(2), emu.readArg(3) >>> 0);
  };
  kernel32.register('WaitForSingleObject', 2, waitForSingleObject);
  kernel32.register('WaitForSingleObjectEx', 3, waitForSingleObject);
  kernel32.register('WaitForMultipleObjects', 4, waitForMultipleObjects);
  kernel32.register('WaitForMultipleObjectsEx', 5, waitForMultipleObjects);

  // --- Names: an object has one for as long as a handle to it is open ---

  const findNamed = (name: string) => emu.session.findNamed<Waitable>(emu, NAMED_TYPES, name);
  const readName = (index: number, wide: boolean): string => {
    const address = emu.readArg(index);
    if (!address) return '';
    return wide ? emu.memory.readUTF16String(address) : emu.memory.readCString(address);
  };
  /** Create an object, or open the one that has the name already */
  const create = (type: string, name: string, object: Waitable): number => {
    const existing = name ? findNamed(name) : null;
    if (existing && existing.type !== type) { emu.lastError = ERROR_INVALID_HANDLE; return 0; }
    emu.lastError = existing ? ERROR_ALREADY_EXISTS : 0;
    if (name) object.name = name;
    return emu.handles.alloc(type, existing?.object ?? object);
  };
  const open = (type: string, wide: boolean) => (): number => { // (access, inherit, name)
    const existing = findNamed(readName(2, wide));
    if (existing?.type === type) return emu.handles.alloc(type, existing.object);
    emu.lastError = existing ? ERROR_INVALID_HANDLE : ERROR_FILE_NOT_FOUND;
    return 0;
  };

  // --- Events ---

  // CreateEvent(security, manualReset, initialState, name)
  const createEvent = (wide: boolean) => () =>
    create('event', readName(3, wide), { manualReset: !!emu.readArg(1), signaled: !!emu.readArg(2) });
  const setEvent = (handle: number, signaled: boolean): number => {
    const event = get(handle);
    if (event?.signaled !== undefined) event.signaled = signaled;
    if (signaled && event) changed(event);
    return 1;
  };
  emu._signalEvent = handle => { setEvent(handle, true); };
  kernel32.register('CreateEventA', 4, createEvent(false));
  kernel32.register('CreateEventW', 4, createEvent(true));
  kernel32.register('OpenEventA', 3, open('event', false));
  kernel32.register('OpenEventW', 3, open('event', true));
  kernel32.register('SetEvent', 1, () => setEvent(emu.readArg(0), true));
  kernel32.register('ResetEvent', 1, () => setEvent(emu.readArg(0), false));
  kernel32.register('PulseEvent', 1, () => {
    setEvent(emu.readArg(0), true);
    for (const other of emu.session.others(emu)) other._waitObjectsChanged?.();
    return setEvent(emu.readArg(0), false);
  });

  // --- Mutexes and semaphores ---

  const createMutex = (wide: boolean) => () => { // (security, initialOwner, name)
    const owned = !!emu.readArg(1);
    return create('mutex', readName(2, wide), { owner: owned ? threadId() : 0, recursion: owned ? 1 : 0 });
  };
  kernel32.register('CreateMutexA', 3, createMutex(false));
  kernel32.register('CreateMutexW', 3, createMutex(true));
  kernel32.register('OpenMutexA', 3, open('mutex', false));
  kernel32.register('OpenMutexW', 3, open('mutex', true));
  kernel32.register('ReleaseMutex', 1, () => {
    const mutex = get(emu.readArg(0));
    if (mutex?.owner === undefined) return 1;
    if (mutex.owner !== threadId()) return 0;
    if (--mutex.recursion! === 0) { mutex.owner = 0; changed(mutex); }
    return 1;
  });

  // CreateSemaphore(security, initialCount, maximumCount, name)
  const createSemaphore = (wide: boolean) => () =>
    create('semaphore', readName(3, wide), { count: emu.readArg(1) | 0, maximum: emu.readArg(2) | 0 });
  kernel32.register('CreateSemaphoreA', 4, createSemaphore(false));
  kernel32.register('CreateSemaphoreW', 4, createSemaphore(true));
  kernel32.register('OpenSemaphoreA', 3, open('semaphore', false));
  kernel32.register('OpenSemaphoreW', 3, open('semaphore', true));
  kernel32.register('ReleaseSemaphore', 3, () => {
    const semaphore = get(emu.readArg(0));
    const released = emu.readArg(1) | 0, previous = emu.readArg(2);
    if (semaphore?.count === undefined) return 1;
    if (released <= 0 || semaphore.count + released > semaphore.maximum!) return 0;
    if (previous) emu.memory.writeU32(previous, semaphore.count);
    semaphore.count += released;
    changed(semaphore);
    return 1;
  });
}
