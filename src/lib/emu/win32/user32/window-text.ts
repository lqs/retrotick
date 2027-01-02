import type { Emulator } from '../../emulator';
import { decodeMBCS, encodeMBCS } from '../../memory';
import { WM_GETTEXT, WM_GETTEXTLENGTH, WM_SETTEXT } from '../types';
import { isPageControl } from './_helpers';
import type { WindowInfo } from './types';

const SIZEOF_WCHAR = 2;

/** Whether the procedure of a window keeps its text, as those of text editors do */
const keepsText = (emu: Emulator, { wndProc, ...wnd }: WindowInfo): boolean =>
  !!wndProc && wndProc !== emu._builtinWndProcA && wndProc !== emu._builtinWndProcW && !isPageControl(wnd as WindowInfo);

/** Use some memory of the program for the time of a call */
function withMemory<T>(emu: Emulator, size: number, use: (at: number) => T): T {
  const at = emu.allocHeap(size), result = use(at);
  emu.callApi('KERNEL32.DLL:HeapFree', 0, 0, at);
  return result;
}

/** The text of a window whose procedure expects the other kind of characters */
function readText(emu: Emulator, wnd: WindowInfo): string {
  const send = (message: number, wParam: number, lParam: number) => emu.callWndProc(wnd.wndProc, wnd.hwnd, message, wParam, lParam) ?? 0;
  const size = send(WM_GETTEXTLENGTH, 0, 0) + 1, { memory } = emu;
  return withMemory(emu, size * SIZEOF_WCHAR, at => {
    const length = send(WM_GETTEXT, size, at);
    return wnd.unicode ? memory.readUTF16String(at).slice(0, length) : decodeMBCS(memory.slice(at, length));
  });
}

/**
 * WM_GETTEXT, WM_GETTEXTLENGTH and WM_SETTEXT for a window that keeps its text itself, with the characters that the caller uses;
 * null for the other windows. Always the last step of an API.
 */
export function sendTextMessage(emu: Emulator, wnd: WindowInfo, message: number, wParam: number, lParam: number, wide: boolean): number | undefined | null {
  if (!keepsText(emu, wnd)) return null;
  if (!!wnd.unicode === wide || (message === WM_SETTEXT && !lParam)) return emu.tailCallWndProc(wnd.wndProc, wnd.hwnd, message, wParam, lParam);
  const { memory } = emu;
  if (message === WM_SETTEXT) {
    const text = wide ? memory.readUTF16String(lParam) : memory.readCString(lParam);
    return withMemory(emu, (text.length + 1) * SIZEOF_WCHAR, at => {
      if (wide) memory.writeCString(at, text); else memory.writeUTF16String(at, text);
      return emu.callWndProc(wnd.wndProc, wnd.hwnd, message, wParam, at);
    });
  }
  const text = readText(emu, wnd);
  if (message === WM_GETTEXTLENGTH) return wide ? text.length : encodeMBCS(text).length;
  return writeWindowText(emu, text, lParam, wParam, wide);
}

/** Write as much of a text as there is room for; returns the characters written */
export function writeWindowText(emu: Emulator, text: string, at: number, size: number, wide: boolean): number {
  if (!size || !at) return 0;
  if (!wide) return emu.memory.writeAnsi(at, text, size);
  const part = text.slice(0, size - 1);
  emu.memory.writeUTF16String(at, part);
  return part.length;
}

export function registerWindowText(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');
  const window = () => emu.handles.get<WindowInfo>(emu.readArg(0));
  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    /** What the built-in procedures do with a message about text */
    const builtin = (wnd: WindowInfo, message: number, wParam: number, lParam: number) => emu._handleBuiltinMessage?.(wnd.hwnd, message, wParam, lParam, wide) ?? 0;
    const send = (wnd: WindowInfo | null, message: number, wParam: number, lParam: number): number | undefined => {
      if (!wnd) return 0;
      const answer = sendTextMessage(emu, wnd, message, wParam, lParam, wide);
      return answer === null ? builtin(wnd, message, wParam, lParam) : answer;
    };
    user32.register(`SetWindowText${suffix}`, 2, () => send(window(), WM_SETTEXT, 0, emu.readArg(1)));
    user32.register(`GetWindowText${suffix}`, 3, () => { // (window, buffer, size)
      const at = emu.readArg(1), size = emu.readArg(2) | 0;
      if (!at || size <= 0) return 0;
      if (wide) emu.memory.writeU16(at, 0); else emu.memory.writeU8(at, 0);
      return send(window(), WM_GETTEXT, size, at);
    });
    user32.register(`GetWindowTextLength${suffix}`, 1, () => send(window(), WM_GETTEXTLENGTH, 0, 0));
  }
}
