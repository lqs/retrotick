import type { Emulator } from '../../emulator';
import {
  SC_CLOSE, SC_MAXIMIZE, SC_MINIMIZE, SC_NEXTWINDOW, SC_PREVWINDOW, SC_RESTORE, VK_CONTROL, VK_F4, VK_F6, VK_TAB, VK_SHIFT, WM_CHILDACTIVATE,
  WM_CLOSE, WM_COMMAND, WM_KEYDOWN, WM_MDICREATE, WM_MDIDESTROY, WM_MDINEXT, WM_NCACTIVATE, WM_SETFOCUS, WM_SETTEXT, WM_SIZE, WM_SYSCOMMAND,
} from '../types';
import { setFocus } from './activation';
import { activateChild, changeState, isMdiClient, refreshWindowMenu, sendTo, setFrameTitle } from './mdi-client';
import type { WindowInfo } from './types';

const SIZEOF_MDICREATESTRUCT = 36, FIRST_SYSTEM_COMMAND = 0xF000, SIZE_MINIMIZED = 1;

export function registerMdi(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL'), { memory } = emu;
  const get = (hwnd: number) => emu.handles.get<WindowInfo>(hwnd) ?? null;

  const defFrameProc = (wide: boolean): number | undefined => { // (hwnd, client, message, wParam, lParam)
    const [hwnd, hClient, message, wParam, lParam] = [0, 1, 2, 3, 4].map(i => emu.readArg(i));
    const client = get(hClient), active = client?.mdiActiveChild ?? 0;
    if (client) {
      if (message === WM_COMMAND) {
        const id = wParam & 0xFFFF;
        if (id >= FIRST_SYSTEM_COMMAND) {
          if (get(active)?.maximized) sendTo(emu, active, WM_SYSCOMMAND, id, lParam);
          return 0;
        }
        const chosen = client.childList?.find(child => client.mdiFirstId && get(child)?.controlId === id);
        if (chosen) {
          if (get(chosen)?.minimized) changeState(emu, client, get(chosen)!, SC_RESTORE);
          activateChild(emu, client, chosen);
          return 0;
        }
      } else if (message === WM_NCACTIVATE) {
        if (active) sendTo(emu, active, WM_NCACTIVATE, wParam, lParam);
      } else if (message === WM_SETTEXT) {
        setFrameTitle(emu, client, !lParam ? '' : wide ? memory.readUTF16String(lParam) : memory.readCString(lParam));
        return 1;
      } else if (message === WM_SETFOCUS) {
        setFocus(emu, active || hClient);
        return 0;
      } else if (message === WM_SIZE && wParam !== SIZE_MINIMIZED) {
        return emu.tailCall(emu._kernelGetProcThunk!('USER32.DLL', 'MoveWindow'), [hClient, 0, 0, lParam & 0xFFFF, lParam >>> 16, 1], () => 0);
      }
    }
    return emu.defWindowProc!(wide, hwnd, message, wParam, lParam);
  };

  const defMdiChildProc = (wide: boolean): number | undefined => {
    const [hwnd, message, wParam, lParam] = [0, 1, 2, 3].map(i => emu.readArg(i));
    const wnd = get(hwnd), client = get(wnd?.parent ?? 0);
    if (wnd && client && isMdiClient(client)) {
      switch (message) {
        case WM_SETTEXT: {
          const result = emu.defWindowProc!(wide, hwnd, message, wParam, lParam);
          refreshWindowMenu(emu, client);
          emu.notifyControlOverlays();
          return result;
        }
        case WM_CLOSE:
          sendTo(emu, client.hwnd, WM_MDIDESTROY, hwnd, 0);
          return 0;
        case WM_SETFOCUS:
        case WM_CHILDACTIVATE:
          activateChild(emu, client, hwnd);
          if (message === WM_CHILDACTIVATE) return 0;
          break;
        case WM_SYSCOMMAND: {
          const command = wParam & 0xFFF0;
          if ([SC_MAXIMIZE, SC_MINIMIZE, SC_RESTORE].includes(command)) {
            changeState(emu, client, wnd, command);
            return 0;
          }
          if (command === SC_NEXTWINDOW || command === SC_PREVWINDOW) {
            sendTo(emu, client.hwnd, WM_MDINEXT, hwnd, command === SC_PREVWINDOW ? 1 : 0);
            return 0;
          }
        }
      }
    }
    return emu.defWindowProc!(wide, hwnd, message, wParam, lParam);
  };

  // Ctrl+F4 closes the active window, Ctrl+F6 and Ctrl+Tab go to the next one
  user32.register('TranslateMDISysAccel', 2, () => {
    const client = get(emu.readArg(0)), at = emu.readArg(1), active = client?.mdiActiveChild;
    if (!active || memory.readU32(at + 4) !== WM_KEYDOWN || !emu.keyStates.has(VK_CONTROL)) return 0;
    const key = memory.readU32(at + 8), back = emu.keyStates.has(VK_SHIFT);
    const command = key === VK_F4 ? SC_CLOSE : key === VK_F6 || key === VK_TAB ? (back ? SC_PREVWINDOW : SC_NEXTWINDOW) : 0;
    if (command) sendTo(emu, active, WM_SYSCOMMAND, command, key);
    return command ? 1 : 0;
  });

  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    user32.register(`DefFrameProc${suffix}`, 5, () => defFrameProc(wide));
    user32.register(`DefMDIChildProc${suffix}`, 4, () => defMdiChildProc(wide));
    user32.register(`CreateMDIWindow${suffix}`, 10, () => { // (class, title, style, x, y, width, height, client window, instance, parameter)
      const [name, title, style, x, y, width, height, client, instance, parameter] = Array.from({ length: 10 }, (_, i) => emu.readArg(i));
      const wnd = get(client);
      if (!wnd) return 0;
      const about = emu.allocHeap(SIZEOF_MDICREATESTRUCT);
      [name, title, instance, x, y, width, height, style, parameter].forEach((value, i) => memory.writeU32(about + i * 4, value));
      return wnd.wndProc
        ? emu.tailCallWndProc(wnd.wndProc, client, WM_MDICREATE, 0, about)
        : emu._handleBuiltinMessage!(client, WM_MDICREATE, 0, about, wide) ?? 0;
    });
  }
}
