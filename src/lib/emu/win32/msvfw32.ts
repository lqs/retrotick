import type { Emulator } from '../emulator';

/** Video for Windows without any installed codec */
export function registerMsvfw32(emu: Emulator): void {
  const msvfw32 = emu.registerDll('MSVFW32.DLL');
  const NONE = 0;

  msvfw32.register('ICInfo', 3, () => NONE);
  msvfw32.register('ICOpen', 3, () => NONE);
  msvfw32.register('ICLocate', 5, () => NONE);
  // cdecl: MCIWndCreate(parent, instance, style, file) makes no window when it can't play
  msvfw32.register('MCIWndCreateA', 0, () => NONE);
  msvfw32.register('MCIWndCreateW', 0, () => NONE);
}
