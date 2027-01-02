import type { Emulator } from '../../emulator';
import { IDCANCEL, IDOK, VK_CANCEL, VK_ESCAPE, VK_RETURN, VK_SHIFT, VK_TAB, WM_COMMAND, WM_GETDLGCODE, WM_KEYDOWN, WS_DISABLED } from '../types';
import { isInside, setFocus } from './activation';
import { translateMessage } from './translate-message';
import type { WindowInfo } from './types';

const WS_TABSTOP = 0x10000, BS_TYPEMASK = 0x0F, BS_DEFPUSHBUTTON = 1;
const ES_MULTILINE = 4, DLGC_WANTTAB = 0x0002, DLGC_WANTALLKEYS = 0x0004;

const isButton = (wnd: WindowInfo): boolean => (wnd.classInfo.baseClassName || wnd.classInfo.className).toUpperCase() === 'BUTTON';
const usable = (wnd: WindowInfo | null): wnd is WindowInfo => !!wnd?.visible && !(wnd.style & WS_DISABLED);

/** The controls of a dialog that Tab goes to, in their order, those in pages inside it included */
function tabStops(emu: Emulator, dialog: WindowInfo): number[] {
  return (dialog.childList ?? []).flatMap(hwnd => {
    const child = emu.handles.get<WindowInfo>(hwnd);
    if (!usable(child)) return [];
    return child.dlgProc ? tabStops(emu, child) : child.style & WS_TABSTOP ? [hwnd] : [];
  });
}

export function nextTabStop(emu: Emulator, dialog: number, from: number, back: boolean): number {
  const wnd = emu.handles.get<WindowInfo>(dialog), stops = wnd ? tabStops(emu, wnd) : [];
  const at = stops.indexOf(from);
  return (at < 0 ? stops[back ? stops.length - 1 : 0] : stops[(at + (back ? stops.length - 1 : 1)) % stops.length]) ?? 0;
}

/** The button that Enter stands for: the one with the focus, or the default one */
export function buttonForEnter(emu: Emulator, dialog: WindowInfo, focused: WindowInfo | null): WindowInfo | null {
  if (focused && isButton(focused) && (focused.style & BS_TYPEMASK) <= BS_DEFPUSHBUTTON) return focused;
  const children = (dialog.childList ?? []).map(hwnd => emu.handles.get<WindowInfo>(hwnd));
  return children.find((child): child is WindowInfo => !!child && isButton(child) && (child.style & BS_TYPEMASK) === BS_DEFPUSHBUTTON) ?? null;
}

/** Move the focus within a dialog: what is in a text field is selected then */
export function focusControl(emu: Emulator, hwnd: number): void {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (wnd && /^EDIT$/i.test(wnd.classInfo.baseClassName || wnd.classInfo.className) && !(wnd.style & ES_MULTILINE)) {
    wnd.editSelStart = 0;
    wnd.editSelEnd = (wnd.domInput?.value ?? wnd.title).length;
    wnd.domInput?.setSelectionRange(0, wnd.editSelEnd);
  }
  setFocus(emu, hwnd);
}

/** IsDialogMessage(dialog, message): handles a message for a dialog without a loop of its own */
export function isDialogMessage(emu: Emulator): number | undefined {
  const dialog = emu.readArg(0), at = emu.readArg(1), wnd = emu.handles.get<WindowInfo>(dialog);
  const [hwnd, message, wParam, lParam] = [0, 4, 8, 12].map(offset => emu.memory.readU32(at + offset));
  if (!wnd || !hwnd || (hwnd !== dialog && !isInside(emu, hwnd, dialog))) return 0;
  const dispatch = (): number | undefined => {
    translateMessage(emu, hwnd, message, wParam, lParam);
    return emu._dispatchMessage!({ hwnd, message, wParam, lParam }, () => 1);
  };
  if (message !== WM_KEYDOWN || ![VK_TAB, VK_RETURN, VK_ESCAPE, VK_CANCEL].includes(wParam)) return dispatch();

  const target = emu.handles.get<WindowInfo>(hwnd);
  const command = (id: number, button: number): number => { emu.postMessage(dialog, WM_COMMAND, id, button); return 1; };
  const handle = (code: number): number | undefined => {
    if (code & DLGC_WANTALLKEYS || (wParam === VK_TAB && code & DLGC_WANTTAB)) return dispatch();
    if (wParam === VK_TAB) {
      const next = nextTabStop(emu, dialog, hwnd, emu.isKeyDown(VK_SHIFT));
      if (next) focusControl(emu, next);
      return 1;
    }
    if (wParam === VK_RETURN) {
      const button = buttonForEnter(emu, wnd, target);
      if (button) return usable(button) ? command(button.controlId ?? IDOK, button.hwnd) : 1;
      return command(IDOK, wnd.children?.get(IDOK) ?? 0);
    }
    const cancel = wnd.children?.get(IDCANCEL) ?? 0, button = emu.handles.get<WindowInfo>(cancel);
    return button && button.style & WS_DISABLED ? 1 : command(IDCANCEL, cancel);
  };
  if (hwnd === dialog || !target?.wndProc) return handle(0);
  return emu.tailCallWndProc(target.wndProc, hwnd, WM_GETDLGCODE, wParam, at, handle);
}
