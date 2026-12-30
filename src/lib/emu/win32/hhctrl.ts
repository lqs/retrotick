import type { Emulator } from '../emulator';

/** HTML Help. There is no viewer for it, which HtmlHelp reports by returning no window. */
export function registerHhctrl(emu: Emulator): void {
  const hhctrl = emu.registerDll('HHCTRL.OCX');
  for (const name of ['HtmlHelpA', 'HtmlHelpW', 'ord_14', 'ord_15']) hhctrl.register(name, 4, () => 0);
}
