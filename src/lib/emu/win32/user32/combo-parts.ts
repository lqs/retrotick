import type { Emulator } from '../../emulator';
import { WS_CHILD, WS_VISIBLE } from '../types';
import { shownHeight } from './_helpers';
import type { WindowInfo, WndClassInfo } from './types';

const CBS_DROPDOWNLIST = 3, CBS_TYPE = 3;
const EDIT_ID = 1001, LIST_ID = 1000;
const WS_POPUP = 0x80000000, WS_BORDER = 0x00800000, ES_AUTOHSCROLL = 0x0080, ES_NOHIDESEL = 0x0100;
/** Space around the text field, and the button beside it */
const BORDER = 3, BUTTON = 18;

export const isComboBox = (wnd: WindowInfo): boolean => (wnd.classInfo.baseClassName ?? wnd.classInfo.className).toUpperCase() === 'COMBOBOX';

/** GetComboBoxInfo(combo box, COMBOBOXINFO) */
export function registerComboBoxInfo(emu: Emulator): void {
  const STATE_SYSTEM_INVISIBLE = 0x8000, CBS_SIMPLE = 1, INFO_SIZE = 52;
  emu.registerDll('USER32.DLL').register('GetComboBoxInfo', 2, () => {
    const hwnd = emu.readArg(0), info = emu.readArg(1), combo = emu.handles.get<WindowInfo>(hwnd);
    if (!combo || !isComboBox(combo) || emu.memory.readU32(info) !== INFO_SIZE) return 0;
    const simple = (combo.style & CBS_TYPE) === CBS_SIMPLE, right = combo.width - BORDER, bottom = shownHeight(combo) - BORDER;
    const split = simple ? right : right - BUTTON + 1;
    const button = simple ? [0, 0, 0, 0] : [split, BORDER, right, bottom];
    [BORDER, BORDER, split, bottom, ...button, simple ? STATE_SYSTEM_INVISIBLE : 0, hwnd, combo.comboEdit ?? 0, combo.comboList ?? 0]
      .forEach((value, i) => emu.memory.writeU32(info + 4 + i * 4, value));
    return 1;
  });
}

/**
 * The windows inside a combo box: its text field, unless only the list may be chosen from,
 * and the drop-down list. Programs look for them to subclass them. The combo box draws and
 * handles them itself, so they only mirror its text, size and items.
 */
export function createComboParts(emu: Emulator, combo: WindowInfo): void {
  if (emu.isNE || !isComboBox(combo) || combo.comboList) return;
  const part = (className: string, parent: number, controlId: number, style: number, mirrored: PropertyDescriptorMap): WindowInfo => {
    const known = emu.windowClasses.get(className.toUpperCase());
    const classInfo: WndClassInfo = {
      style: 0, wndProc: 0, cbClsExtra: 0, cbWndExtra: 0, hInstance: 0, hIcon: 0, hCursor: 0, hbrBackground: 0, menuName: 0, ...known, className,
    };
    const wnd: WindowInfo = {
      hwnd: 0, classInfo, wndProc: 0, parent, x: 0, y: 0, width: 0, height: 0, style, exStyle: 0, title: '', visible: !!(style & WS_VISIBLE),
      hMenu: 0, extraBytes: new Uint8Array(0), userData: 0, controlId, ownerThreadId: combo.ownerThreadId, comboPart: true,
    };
    Object.defineProperties(wnd, mirrored);
    wnd.hwnd = emu.handles.alloc('window', wnd);
    return wnd;
  };
  const mirror = <K extends 'title' | 'hFont' | 'cbItems' | 'cbSelectedIndex'>(name: K): PropertyDescriptor => ({
    get: () => combo[name], set: (value: WindowInfo[K]) => { combo[name] = value; },
  });
  /** Only the combo box moves its parts */
  const measured = (get: () => number): PropertyDescriptor => ({ get, set: () => {} });

  if ((combo.style & CBS_TYPE) !== CBS_DROPDOWNLIST) {
    const edit = part('Edit', combo.hwnd, EDIT_ID, (WS_CHILD | WS_VISIBLE | ES_AUTOHSCROLL | ES_NOHIDESEL) >>> 0, {
      title: mirror('title'), hFont: mirror('hFont'), x: measured(() => BORDER), y: measured(() => BORDER),
      width: measured(() => Math.max(0, combo.width - 2 * BORDER - BUTTON)), height: measured(() => Math.max(0, shownHeight(combo) - 2 * BORDER)),
    });
    combo.comboEdit = edit.hwnd;
    (combo.children ??= new Map()).set(EDIT_ID, edit.hwnd);
    (combo.childList ??= []).unshift(edit.hwnd);
  }
  combo.comboList = part('ComboLBox', 0, LIST_ID, (WS_POPUP | WS_BORDER) >>> 0, {
    hFont: mirror('hFont'), lbItems: mirror('cbItems'), lbSelectedIndex: mirror('cbSelectedIndex'),
    width: measured(() => combo.width), height: measured(() => combo.height),
  }).hwnd;
}
