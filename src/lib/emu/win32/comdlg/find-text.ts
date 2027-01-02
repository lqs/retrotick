import type { Emulator } from '../../emulator';
import { dialogStrings } from '../../../dialog-strings';
import { t } from '../../../regional-settings';
import { writeTemplate, type Item } from '../prop-sheet-layout';
import { IDCANCEL, IDOK, WM_COMMAND, WM_DESTROY, WM_INITDIALOG, WS_DISABLED, WS_VISIBLE } from '../types';
import type { WindowInfo } from '../user32/types';
import { CDERR_INITIALIZATION, CDERR_STRUCTSIZE, dialogError, FRERR_BUFFERLENGTHZERO, helpSender } from './common';

export const FINDMSGSTRING = 'commdlg_FindReplace';
// Flags of FINDREPLACE
export const FR_DOWN = 1, FR_WHOLEWORD = 2, FR_MATCHCASE = 4, FR_FINDNEXT = 8, FR_REPLACE = 0x10, FR_REPLACEALL = 0x20, FR_DIALOGTERM = 0x40, FR_SHOWHELP = 0x80;
export const FR_NOUPDOWN = 0x400, FR_NOMATCHCASE = 0x800, FR_NOWHOLEWORD = 0x1000, FR_HIDEUPDOWN = 0x4000, FR_HIDEMATCHCASE = 0x8000, FR_HIDEWHOLEWORD = 0x10000;
const FR_ENABLEHOOK = 0x100, FR_ENABLETEMPLATE = 0x200, FR_ENABLETEMPLATEHANDLE = 0x2000;
/** What the program hears is one of these */
export const FR_ACTIONS = FR_FINDNEXT | FR_REPLACE | FR_REPLACEALL | FR_DIALOGTERM;
/** Members of FINDREPLACE */
const PLACE = { owner: 4, instance: 8, flags: 12, find: 16, replace: 20, findSize: 24, replaceSize: 26, hook: 32, template: 36 }, SIZEOF_FINDREPLACE = 40;

/** Controls, whose numbers programs rely on */
const REPLACE = 0x400, REPLACE_ALL = 0x401, HELP = 0x40E, WHOLE_WORD = 0x410, MATCH_CASE = 0x411, UP = 0x420, DOWN = 0x421, DIRECTION = 0x430;
const FIND_EDIT = 0x480, REPLACE_EDIT = 0x481, LABEL = 0xFFFF;
/** Place in the window of the owner, in dialog units */
const FROM_LEFT = 30, FROM_TOP = 73;
const BS_DEFPUSHBUTTON = 1, BS_AUTOCHECKBOX = 3, BS_GROUPBOX = 7, BS_AUTORADIOBUTTON = 9;
const WS_TABSTOP = 0x10000, WS_GROUP = 0x20000, WS_BORDER = 0x800000, ES_AUTOHSCROLL = 0x80, EN_CHANGE = 0x300, EM_LIMITTEXT = 0xC5;

/** Dialog units, as in the dialogs of Windows */
function items(replace: boolean, flags: number): { width: number; height: number; controls: Item[] } {
  const words = dialogStrings(), page = t(), controls: Item[] = [], row = replace ? 17 : 0;
  const add = (className: string, id: number, text: string, style: number, [x, y, cx, cy]: [number, number, number, number], shown = true) =>
    controls.push({ className, id, text, style: style | (shown ? WS_VISIBLE : 0), x, y, cx, cy });
  const width = replace ? 244 : 250, buttons = width - 60;
  const edit = WS_TABSTOP | WS_GROUP | WS_BORDER | ES_AUTOHSCROLL, button = WS_TABSTOP | WS_GROUP;
  add('STATIC', LABEL, page.findWhat, 0, [4, 9, 52, 8]);
  add('EDIT', FIND_EDIT, '', edit, [58, 7, buttons - 64, 12]);
  if (replace) {
    add('STATIC', LABEL, page.replaceWith, 0, [4, 26, 52, 8]);
    add('EDIT', REPLACE_EDIT, '', edit, [58, 24, buttons - 64, 12]);
  }
  add('BUTTON', WHOLE_WORD, words.wholeWord, BS_AUTOCHECKBOX | WS_TABSTOP | WS_GROUP, [5, 29 + row, replace ? 170 : 108, 12], !(flags & FR_HIDEWHOLEWORD));
  add('BUTTON', MATCH_CASE, words.matchCase, BS_AUTOCHECKBOX | WS_TABSTOP, [5, 45 + row, replace ? 170 : 108, 12], !(flags & FR_HIDEMATCHCASE));
  if (!replace) {
    const shown = !(flags & FR_HIDEUPDOWN);
    add('BUTTON', DIRECTION, words.direction, BS_GROUPBOX | WS_GROUP, [114, 26, 72, 28], shown);
    add('BUTTON', UP, words.up, BS_AUTORADIOBUTTON | WS_GROUP | WS_TABSTOP, [118, 38, 32, 12], shown);
    add('BUTTON', DOWN, words.down, BS_AUTORADIOBUTTON | WS_TABSTOP, [150, 38, 34, 12], shown);
  }
  let y = 5;
  const place = (id: number, text: string, style = button, shown = true) => { add('BUTTON', id, text, style, [buttons, y, 56, 14], shown); y += replace ? 17 : 18; };
  place(IDOK, page.findNext, button | BS_DEFPUSHBUTTON);
  if (replace) { place(REPLACE, page.replaceBtn); place(REPLACE_ALL, page.replaceAll); }
  place(IDCANCEL, page.cancel);
  place(HELP, words.help, button, !!(flags & FR_SHOWHELP));
  return { width, height: replace ? 94 : 62, controls };
}

interface OpenDialog { at: number; wide: boolean; replace: boolean }

/** FindText and ReplaceText for 32-bit programs: a real dialog, whose owner does the work when a message tells it to */
export function registerFindText(emu: Emulator): void {
  const comdlg32 = emu.registerDll('COMDLG32.DLL'), { memory } = emu;
  const dialogs = new Map<number, OpenDialog>();
  let opening: OpenDialog | null = null;
  const thunk = (dll: string, name: string) => emu._kernelGetProcThunk?.(dll, name) ?? 0;
  const control = (hwnd: number, id: number) => emu.handles.get<WindowInfo>(emu.handles.get<WindowInfo>(hwnd)?.children?.get(id) ?? 0);
  const textOf = (hwnd: number, id: number) => { const wnd = control(hwnd, id); return wnd?.domInput?.value ?? wnd?.title ?? ''; };
  const enable = (hwnd: number, id: number, enabled: boolean) => {
    const wnd = control(hwnd, id);
    if (wnd) wnd.style = enabled ? wnd.style & ~WS_DISABLED : (wnd.style | WS_DISABLED) >>> 0;
  };
  const setText = (hwnd: number, id: number, address: number, size: number, wide: boolean) => {
    const wnd = control(hwnd, id);
    if (!wnd) return;
    wnd.title = !address ? '' : wide ? memory.readUTF16String(address) : memory.readCString(address);
    if (wnd.wndProc) emu.callWndProc(wnd.wndProc, wnd.hwnd, EM_LIMITTEXT, Math.max(0, size - 1), 0);
  };

  const initialise = (hwnd: number, { at, wide }: OpenDialog) => {
    const flags = memory.readU32(at + PLACE.flags);
    setText(hwnd, FIND_EDIT, memory.readU32(at + PLACE.find), memory.readU16(at + PLACE.findSize), wide);
    setText(hwnd, REPLACE_EDIT, memory.readU32(at + PLACE.replace), memory.readU16(at + PLACE.replaceSize), wide);
    for (const [id, on] of [[WHOLE_WORD, flags & FR_WHOLEWORD], [MATCH_CASE, flags & FR_MATCHCASE], [DOWN, flags & FR_DOWN], [UP, ~flags & FR_DOWN]] as const) {
      const box = control(hwnd, id);
      if (box) box.checked = on ? 1 : 0;
    }
    if (flags & FR_NOWHOLEWORD) enable(hwnd, WHOLE_WORD, false);
    if (flags & FR_NOMATCHCASE) enable(hwnd, MATCH_CASE, false);
    if (flags & FR_NOUPDOWN) for (const id of [DIRECTION, UP, DOWN]) enable(hwnd, id, false);
    enableSearch(hwnd);
  };
  const enableSearch = (hwnd: number) => {
    const any = !!textOf(hwnd, FIND_EDIT);
    for (const id of [IDOK, REPLACE, REPLACE_ALL]) enable(hwnd, id, any);
    emu.notifyControlOverlays();
  };

  /** Write what was entered into the structure and tell the owner */
  const tell = (hwnd: number, { at, wide, replace }: OpenDialog, action: number, then: () => number | undefined): number | undefined => {
    let flags = memory.readU32(at + PLACE.flags) & ~(FR_ACTIONS | FR_DOWN | FR_WHOLEWORD | FR_MATCHCASE) | action;
    if (replace || control(hwnd, DOWN)?.checked) flags |= FR_DOWN;
    if (control(hwnd, WHOLE_WORD)?.checked) flags |= FR_WHOLEWORD;
    if (control(hwnd, MATCH_CASE)?.checked) flags |= FR_MATCHCASE;
    memory.writeU32(at + PLACE.flags, flags >>> 0);
    const store = (id: number, address: number, size: number) => {
      const text = textOf(hwnd, id);
      if (!address || !size) return;
      if (wide) memory.writeUTF16String(address, text.slice(0, size - 1)); else memory.writeAnsi(address, text, size);
    };
    if (action !== FR_DIALOGTERM) {
      store(FIND_EDIT, memory.readU32(at + PLACE.find), memory.readU16(at + PLACE.findSize));
      if (replace) store(REPLACE_EDIT, memory.readU32(at + PLACE.replace), memory.readU16(at + PLACE.replaceSize));
    }
    return emu.tailCall(thunk('USER32.DLL', `SendMessage${wide ? 'W' : 'A'}`), [memory.readU32(at + PLACE.owner), emu.session.messageNumber(FINDMSGSTRING), 0, at], then);
  };

  const handle = (hwnd: number, dialog: OpenDialog, message: number, wParam: number): number | undefined => {
    if (message === WM_DESTROY) { dialogs.delete(hwnd); return 0; }
    if (message !== WM_COMMAND) return 0;
    const id = wParam & 0xFFFF;
    switch (id) {
      case FIND_EDIT:
        if (wParam >>> 16 === EN_CHANGE) enableSearch(hwnd);
        return 1;
      case IDOK: case REPLACE: case REPLACE_ALL:
        if (!textOf(hwnd, FIND_EDIT)) return 1;
        return tell(hwnd, dialog, id === IDOK ? FR_FINDNEXT : id === REPLACE ? FR_REPLACE : FR_REPLACEALL, () => 1);
      case IDCANCEL:
        return tell(hwnd, dialog, FR_DIALOGTERM, () => (emu.handles.get(hwnd) ? emu.tailCall(thunk('USER32.DLL', 'DestroyWindow'), [hwnd], () => 1) : 1));
      case HELP:
        helpSender(emu, memory.readU32(dialog.at + PLACE.owner), dialog.at)();
        return 1;
      default: return 0;
    }
  };

  comdlg32.register('FindReplaceDlgProc', 4, () => {
    const [hwnd, message, wParam, lParam] = [0, 1, 2, 3].map(i => emu.readArg(i));
    if (opening && message === WM_INITDIALOG) { dialogs.set(hwnd, opening); opening = null; }
    const dialog = dialogs.get(hwnd);
    if (!dialog) return 0;
    const hook = memory.readU32(dialog.at + PLACE.flags) & FR_ENABLEHOOK ? memory.readU32(dialog.at + PLACE.hook) : 0;
    const ask = (then: (answer: number) => number | undefined) => (hook ? emu.tailCall(hook, [hwnd, message, wParam, lParam], then) : then(0));
    if (message === WM_INITDIALOG) {
      initialise(hwnd, dialog);
      return ask(answer => (hook ? answer : 1));
    }
    return ask(answer => answer || handle(hwnd, dialog, message, wParam));
  });

  const open = (wide: boolean, replace: boolean) => (): number | undefined => {
    const at = emu.readArg(0);
    if (!at) return dialogError(emu, CDERR_INITIALIZATION);
    if (memory.readU32(at) !== SIZEOF_FINDREPLACE) return dialogError(emu, CDERR_STRUCTSIZE);
    const empty = (text: number, size: number) => !memory.readU32(at + text) || !memory.readU16(at + size);
    if (empty(PLACE.find, PLACE.findSize) || (replace && empty(PLACE.replace, PLACE.replaceSize))) return dialogError(emu, FRERR_BUFFERLENGTHZERO);
    dialogError(emu, 0);
    const flags = memory.readU32(at + PLACE.flags), owner = memory.readU32(at + PLACE.owner), instance = memory.readU32(at + PLACE.instance);
    const procedure = thunk('COMDLG32.DLL', 'FindReplaceDlgProc'), suffix = wide ? 'W' : 'A';
    opening = { at, wide, replace };
    const show = (hwnd: number) => (hwnd ? emu.tailCall(thunk('USER32.DLL', 'ShowWindow'), [hwnd, 1], () => hwnd) : dialogError(emu, CDERR_INITIALIZATION));
    if (flags & FR_ENABLETEMPLATE) {
      return emu.tailCall(thunk('USER32.DLL', `CreateDialogParam${suffix}`), [instance, memory.readU32(at + PLACE.template), owner, procedure, at], show);
    }
    const layout = items(replace, flags);
    const template = flags & FR_ENABLETEMPLATEHANDLE ? emu.callApi('KERNEL32.DLL:GlobalLock', instance) || instance
      : writeTemplate(emu, replace ? t().replaceTitle : t().findTitle, layout.width, layout.height, layout.controls, FROM_LEFT, FROM_TOP);
    return emu.tailCall(thunk('USER32.DLL', `CreateDialogIndirectParam${suffix}`), [0, template, owner, procedure, at], show);
  };
  for (const wide of [false, true]) {
    comdlg32.register(`FindText${wide ? 'W' : 'A'}`, 1, open(wide, false));
    comdlg32.register(`ReplaceText${wide ? 'W' : 'A'}`, 1, open(wide, true));
  }
}
