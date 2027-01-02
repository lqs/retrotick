import type { Emulator } from '../../emulator';
import { VK_BACK, VK_RETURN, VK_TAB } from '../types';
import type { WindowInfo } from './types';

const ES_MULTILINE = 0x0004, ES_UPPERCASE = 0x0008, ES_LOWERCASE = 0x0010, ES_READONLY = 0x0800, ES_NUMBER = 0x2000;
const FIRST_PRINTABLE = 0x20;

/** Do something that needs the focus in a field of the page, and give the focus back */
export function withFocus<T>(field: HTMLInputElement | HTMLTextAreaElement, action: () => T): T {
  const before = document.activeElement;
  if (before === field) return action();
  field.focus({ preventScroll: true });
  const result = action();
  if (before instanceof HTMLElement && before !== document.body) before.focus({ preventScroll: true }); else field.blur();
  return result;
}

/** What an edit control puts into its text for a WM_CHAR; null for a character that it does not take */
function textOf({ style }: WindowInfo, code: number): string | null {
  const isMultiline = !!(style & ES_MULTILINE);
  if (code === VK_RETURN) return isMultiline ? '\n' : null;
  if (code === VK_TAB) return isMultiline ? '\t' : null;
  if (code < FIRST_PRINTABLE) return null;
  const character = String.fromCharCode(code);
  if (style & ES_NUMBER && !/\d/.test(character)) return null;
  return style & ES_UPPERCASE ? character.toUpperCase() : style & ES_LOWERCASE ? character.toLowerCase() : character;
}

/** WM_CHAR of an edit control. Programs that take its procedure over see the keys first, and pass on those they like */
export function typeCharacter(emu: Emulator, wnd: WindowInfo, code: number): void {
  if (wnd.style & ES_READONLY) return;
  const isBackspace = code === VK_BACK, typed = isBackspace ? '' : textOf(wnd, code), field = wnd.domInput, text = field?.value ?? wnd.title;
  if (typed === null) return;
  const [start, end] = (field ? [field.selectionStart, field.selectionEnd] : [wnd.editSelStart, wnd.editSelEnd]).map(at => at ?? text.length);
  if (wnd.editLimit && text.length - (end - start) + typed.length > wnd.editLimit) return;
  wnd.editModified = true;
  if (field) { // the browser reports the change, and can undo it
    withFocus(field, () => (isBackspace ? document.execCommand('delete') : document.execCommand('insertText', false, typed)));
    return;
  }
  const from = isBackspace && start === end ? Math.max(0, start - 1) : start;
  wnd.title = text.slice(0, from) + typed + text.slice(end);
  wnd.editSelStart = wnd.editSelEnd = from + typed.length;
  emu.notifyControlOverlays();
}
