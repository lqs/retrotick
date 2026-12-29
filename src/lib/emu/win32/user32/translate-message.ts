import type { Emulator } from '../../emulator';
import { WM_CHAR, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP } from '../types';

/** What TranslateMessage does for Win32 and Win16: the character of a pressed key becomes the next message */
export function translateMessage(emu: Emulator, hwnd: number, message: number, wParam: number, lParam: number): number {
  const char = message === WM_KEYDOWN ? emu.keyChars.get(wParam) : undefined;
  if (char !== undefined) emu.messageQueue.unshift({ hwnd, message: WM_CHAR, wParam: char, lParam });
  return [WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP].includes(message) ? 1 : 0;
}
