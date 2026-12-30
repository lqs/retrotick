import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import { WS_CHILD } from '../types';
import { activateWindow, setFocus } from './activation';
import { topLevelOf } from './top-level';

export function registerFocus(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  user32.register('GetFocus', 0, () => {
    if (emu.focusedWindow) return emu.focusedWindow;
    // Nothing has taken the focus yet: report the first visible child
    const parentHwnd = emu.mainWindow;
    const parentWnd = emu.handles.get<WindowInfo>(parentHwnd);
    if (parentWnd?.childList) {
      for (const childHwnd of parentWnd.childList) {
        const child = emu.handles.get<WindowInfo>(childHwnd);
        if (child?.visible) return childHwnd;
      }
    }
    return emu.focusedWindow;
  });

  user32.register('SetFocus', 1, () => setFocus(emu, emu.readArg(0)));

  user32.register('GetActiveWindow', 0, () => emu.activeWindow || emu.mainWindow || 0);
  user32.register('SetActiveWindow', 1, () => {
    const hwnd = emu.readArg(0), wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!wnd) return 0;
    return wnd.style & WS_CHILD ? emu.activeWindow : activateWindow(emu, hwnd); // only top-level windows can be active
  });
  user32.register('GetForegroundWindow', 0, () => emu.activeWindow || emu.mainWindow || 0);
  user32.register('SetForegroundWindow', 1, () => {
    const hwnd = emu.readArg(0);
    const top = topLevelOf(emu, hwnd);
    if (!top) return 0;
    activateWindow(emu, top.hwnd);
    return 1;
  });
}
