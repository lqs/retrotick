import type { Emulator } from '../../emulator';

/** Threads that are started through the C runtime */
export function registerCrtThreads(emu: Emulator): void {
  const crt = emu.registerDll('MSVCRT.DLL');
  const api = (name: string) => emu.apiDefs.get(`KERNEL32.DLL:${name}`)!.handler(emu);

  // _beginthreadex(security, stackSize, start, arg, flags, idPtr), like CreateThread
  crt.register('_beginthreadex', 0, () => api('CreateThread'));
  // _beginthread(start, stackSize, arg); a cdecl function takes its argument from the same place, and threads clean up nothing
  crt.register('_beginthread', 0, () => emu.startThread!(emu.readArg(0), emu.readArg(2), emu.readArg(1)));
  crt.register('_endthreadex', 0, () => api('ExitThread'));
  crt.register('_endthread', 0, () => emu.endThread!(0));
}
