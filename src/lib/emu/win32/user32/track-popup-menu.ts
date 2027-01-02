import type { Emulator } from '../../emulator';
import { WM_COMMAND, WM_ENTERMENULOOP, WM_EXITMENULOOP, WM_INITMENU, WM_INITMENUPOPUP } from '../types';
import { menuItems } from './menu-data';
import { drawMenuItems } from './menu-pictures';
import type { WindowInfo } from './types';

const TPM_NONOTIFY = 0x80, TPM_RETURNCMD = 0x100;

/** Context menus: the UI shows them and the call waits for the choice, so it has to be the last step of an API handler */
export function trackPopupMenu(emu: Emulator, menu: number, flags: number, x: number, y: number, hwnd: number): number | undefined {
  const show = emu.onPopupMenu, wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!show) return 0;
  const notified = wnd?.wndProc && !(flags & TPM_NONOTIFY) ? wnd.wndProc : 0;
  const notify = (messages: [number, number, number][], then: () => number | undefined): number | undefined => {
    const [first, ...rest] = messages;
    return first ? emu.tailCallWndProc(notified, hwnd, ...first, () => notify(rest, then)) : then();
  };
  const choose = () => {
    drawMenuItems(emu, hwnd, menu, true);
    const complete = emu.suspendCall(true);
    show({ items: menuItems(emu, menu), x, y, onOpen: handle => emu.initMenuPopup(hwnd, handle, 0), onDone: id => {
      // The program goes on only after it has the command
      if (id && !(flags & TPM_RETURNCMD)) emu.postMessage(hwnd, WM_COMMAND, id, 0);
      if (notified) emu.postMessage(hwnd, WM_EXITMENULOOP, 1, 0);
      complete(() => flags & TPM_RETURNCMD ? id : 1);
    } });
    return undefined;
  };
  return notify(notified ? [[WM_ENTERMENULOOP, 1, 0], [WM_INITMENU, menu, 0], [WM_INITMENUPOPUP, menu, 0]] : [], choose);
}

export function registerTrackPopupMenu(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');
  user32.register('TrackPopupMenu', 7, () => trackPopupMenu(emu, emu.readArg(0), emu.readArg(1), emu.readArg(2) | 0, emu.readArg(3) | 0, emu.readArg(5)));
  user32.register('TrackPopupMenuEx', 6, () => trackPopupMenu(emu, emu.readArg(0), emu.readArg(1), emu.readArg(2) | 0, emu.readArg(3) | 0, emu.readArg(4)));
}
