import type { Emulator } from '../../emulator';

interface Work { callback: number; context: number; address: number; running: number; waiting: (() => void)[] }

const WORK_SIZE = 16;

/** Work for the thread pool: each piece runs on a thread of its own */
export function registerThreadpool(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');
  const works = new Map<number, Work>();
  let entry = 0;

  /** Where such a thread begins; its parameter is the work */
  const run = (): number | undefined => {
    const work = works.get(emu.readArg(0));
    if (!work) return 0;
    return emu.tailCall(work.callback, [0, work.context, work.address], () => {
      if (--work.running === 0) work.waiting.splice(0).forEach(wake => wake());
      return 0;
    });
  };

  kernel32.register('CreateThreadpoolWork', 3, () => { // (callback, context, environment)
    const address = emu.allocHeap(WORK_SIZE);
    works.set(address, { callback: emu.readArg(0), context: emu.readArg(1), address, running: 0, waiting: [] });
    return address;
  });
  kernel32.register('SubmitThreadpoolWork', 1, () => {
    const work = works.get(emu.readArg(0));
    if (!work) return 0;
    entry ||= emu._kernelMakeComThunk!('thread pool work', 4, run);
    work.running++;
    emu.handles.free(emu.callApi('KERNEL32.DLL:CreateThread', 0, 0, entry, work.address, 0, 0));
    return 0;
  });
  kernel32.register('WaitForThreadpoolWorkCallbacks', 2, () => { // (work, cancel those that have not begun)
    const work = works.get(emu.readArg(0));
    if (!work?.running) return 0;
    const wake = emu.parkThen(() => 0, emu._currentThunkStackBytes);
    if (!wake) return 0;
    work.waiting.push(wake);
    return undefined;
  });
  kernel32.register('CloseThreadpoolWork', 1, () => 0); // it may still run
  kernel32.register('FreeLibraryWhenCallbackReturns', 2, () => 0);
}
