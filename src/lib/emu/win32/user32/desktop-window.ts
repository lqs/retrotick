import type { Emulator } from '../../emulator';
import { DESKTOP_WINDOW, GWL_EXSTYLE, GWL_STYLE, WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_VISIBLE } from '../types';

// The window behind all others. Here it has no object, and most functions see 0 when a program passes its handle.

const DESKTOP_CLASS = '#32769';

/** What functions answer that treat the desktop differently from no window. To be called after all are registered. */
export function registerDesktopWindow(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');
  user32.register('GetDesktopWindow', 0, () => (emu.isNE ? 0 : DESKTOP_WINDOW));

  const answer = (name: string, desktop: () => number) => {
    const definition = emu.apiDefs.get(`USER32.DLL:${name}`);
    if (!definition) return;
    const { handler } = definition;
    definition.handler = from => (from.isDesktopArg(0) ? desktop() : handler(from));
  };
  const styles = new Map([[GWL_STYLE, WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN], [GWL_EXSTYLE, 0]]);
  for (const name of ['IsWindow', 'IsWindowVisible', 'IsWindowEnabled', 'IsWindowUnicode']) answer(name, () => 1);
  answer('GetClassNameA', () => emu.memory.writeAnsi(emu.readArg(1), DESKTOP_CLASS, emu.readArg(2)));
  answer('GetClassNameW', () => {
    const size = emu.readArg(2) | 0, text = DESKTOP_CLASS.slice(0, Math.max(0, size - 1));
    if (size > 0) emu.memory.writeUTF16String(emu.readArg(1), text);
    return text.length;
  });
  for (const suffix of ['A', 'W']) answer(`GetWindowLong${suffix}`, () => (styles.get(emu.readArg(1) | 0) ?? 0) >>> 0);
}
