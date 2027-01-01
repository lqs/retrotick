import type { Emulator, Win16Module } from '../../emulator';
import { emuCallProc16 } from '../../emu-exec16';
import { findNamedResource } from '../../ne-resources';
import { parseMenuTemplate } from '../../../pe/extract-menu';
import type { AccelEntry } from '../../../pe/types';
import { WM_COMMAND } from '../../win32/types';
import { acceleratorCommand } from '../../win32/user32/accelerators';
import { registerCreateWindow } from '../../win32/user32/create-window';
import { registerDialog } from '../../win32/user32/dialog';
import { childrenOf, descendantsOf } from '../../win32/user32/find-window';
import { registerInput } from '../../win32/user32/input';
import { registerInputState } from '../../win32/user32/input-state';
import { registerMenu } from '../../win32/user32/menu';
import { menuFromTemplate } from '../../win32/user32/menu-data';
import { registerMisc } from '../../win32/user32/misc';
import { registerPaint } from '../../win32/user32/paint';
import { grayed, registerTextOutput, tabbedText } from '../../win32/user32/text-output';
import type { WindowInfo } from '../../win32/user32/types';
import { registerUpdateRegion } from '../../win32/user32/update-region';
import { invalidate } from '../../update-area';
import { trackPopupMenu } from '../../win32/user32/track-popup-menu';
import { registerShared, Scratch, wideHandle, type Shared } from '../shared';

// USER functions whose work is done by USER32

const RT_MENU = 4, RT_ACCELERATOR = 9;
/** ACCEL in resources: flags (byte), key, command */
const SIZEOF_ACCEL = 5, ACCEL_KEY = 1, ACCEL_COMMAND = 3, LAST_ENTRY = 0x80;
/** MSG: window, message, key */
const MSG_MESSAGE = 2, MSG_WPARAM = 4;
const GW_HWNDPREV = 3;
const FROM_ACCELERATOR = 1 << 16;

const SHARED: Shared[] = [
  // Menus
  [151, 'CreateMenu', ''], [152, 'DestroyMenu', 'h'], [153, 'ChangeMenu', 'hwpww', 'ChangeMenuA'], [154, 'CheckMenuItem', 'hww'],
  [155, 'EnableMenuItem', 'hww'], [156, 'GetSystemMenu', 'hw'], [157, 'GetMenu', 'h'], [158, 'SetMenu', 'hh'], [159, 'GetSubMenu', 'hw'],
  [160, 'DrawMenuBar', 'h'], [161, 'GetMenuString', 'hwpww', 'GetMenuStringA'], [162, 'HiliteMenuItem', 'hhww'], [187, 'EndMenu', ''],
  [250, 'GetMenuState', 'hww'], [263, 'GetMenuItemCount', 'h'], [264, 'GetMenuItemID', 'hw'], [358, 'IsMenu', 'h'],
  [410, 'InsertMenu', 'hwwwp', 'InsertMenuA'], [411, 'AppendMenu', 'hwwp', 'AppendMenuA'], [412, 'RemoveMenu', 'hww'], [413, 'DeleteMenu', 'hww'],
  [414, 'ModifyMenu', 'hwwwp', 'ModifyMenuA'], [415, 'CreatePopupMenu', ''], [417, 'GetMenuCheckMarkDimensions', ''], [418, 'SetMenuItemBitmaps', 'hwwhh'],
  // Windows
  [31, 'IsIconic', 'h'], [34, 'EnableWindow', 'hw'], [35, 'IsWindowEnabled', 'h'], [46, 'GetParent', 'h'],
  [48, 'IsChild', 'hh'], [105, 'FlashWindow', 'hw'], [228, 'GetNextDlgTabItem', 'hhw'], [227, 'GetNextDlgGroupItem', 'hhw'],
  [272, 'IsZoomed', 'h'], [286, 'GetDesktopWindow', ''], [287, 'GetLastActivePopup', 'h'],
  // What has to be painted
  [125, 'InvalidateRect', 'hRw'], [126, 'InvalidateRgn', 'hhw'], [127, 'ValidateRect', 'hR'], [128, 'ValidateRgn', 'hh'],
  [190, 'GetUpdateRect', 'hrw'], [237, 'GetUpdateRgn', 'hhw'], [238, 'ExcludeUpdateRgn', 'hh'],
  // Keyboard and caret
  [106, 'GetKeyState', 'w'], [222, 'GetKeyboardState', 'p'], [223, 'SetKeyboardState', 'p'], [249, 'GetAsyncKeyState', 'w'], [335, 'GetInputState', ''],
  [163, 'CreateCaret', 'hhss'], [164, 'DestroyCaret', ''], [165, 'SetCaretPos', 'ss'], [166, 'HideCaret', 'h'], [167, 'ShowCaret', 'h'], [183, 'GetCaretPos', 'o'],
  // Drawing
  [81, 'FillRect', 'hRh'], [82, 'InvertRect', 'hR'], [83, 'FrameRect', 'hRh'], [466, 'DrawFocusRect', 'hR'],
];

/** Load a menu from the resources of a program or library; 0 when there is none with that name */
export function loadMenu16(emu: Emulator, instance: number, name: number): number {
  const found = name ? findNamedResource(emu, instance, RT_MENU, name) : null;
  return found ? menuFromTemplate(emu, parseMenuTemplate(found.file, found.entry.fileOffset, found.entry.length, emu.peInfo.neEncoding).items) : 0;
}

export function registerSharedUser(emu: Emulator, user: Win16Module): void {
  const { memory } = emu, scratch = new Scratch(emu);
  for (const register of [registerCreateWindow, registerDialog, registerInput, registerInputState, registerMenu, registerMisc, registerPaint, registerTextOutput, registerUpdateRegion]) register(emu);
  registerShared(emu, user, 'USER32.DLL', scratch, SHARED);

  user.register('LoadMenu', 6, () => {
    const [instance, name] = emu.readPascalArgs16([2, 4]);
    return loadMenu16(emu, instance, name);
  }, 150);
  user.register('LoadMenuIndirect', 4, () => {
    const at = emu.readArg16DWord(0), rest = 0x10000 - (at & 0xFFFF), bytes = memory.slice(at, rest).slice();
    return menuFromTemplate(emu, parseMenuTemplate(bytes.buffer, 0, bytes.length, emu.peInfo.neEncoding).items);
  }, 220);
  user.register('TrackPopupMenu', 16, () => { // (menu, flags, x, y, reserved, window, rectangle)
    const [menu, flags, x, y, , hwnd] = emu.readPascalArgs16([2, 2, 2, 2, 2, 2, 4]);
    return trackPopupMenu(emu, menu, flags, x << 16 >> 16, y << 16 >> 16, hwnd);
  }, 416);

  user.register('LoadAccelerators', 6, () => {
    const [instance, name] = emu.readPascalArgs16([2, 4]), found = findNamedResource(emu, instance, RT_ACCELERATOR, name);
    if (!found) return 0;
    const { fileOffset, length } = found.entry, view = new DataView(found.file, fileOffset, length), entries: AccelEntry[] = [];
    for (let at = 0; at + SIZEOF_ACCEL <= length; at += SIZEOF_ACCEL) {
      const flags = view.getUint8(at);
      entries.push({ fVirt: flags & ~LAST_ENTRY, key: view.getUint16(at + ACCEL_KEY, true), cmd: view.getUint16(at + ACCEL_COMMAND, true), keyName: '' });
      if (flags & LAST_ENTRY) break;
    }
    return emu.handles.alloc('accel', { entries });
  }, 177);
  user.register('TranslateAccelerator', 8, () => { // (window, table, message)
    const [hwnd, table, message] = emu.readPascalArgs16([2, 2, 4]);
    const found = acceleratorCommand(emu, table, memory.readU16(message + MSG_MESSAGE), memory.readU16(message + MSG_WPARAM));
    if (found) emu.postMessage(hwnd, found.message, found.command, found.message === WM_COMMAND ? FROM_ACCELERATOR : 0);
    return found ? 1 : 0;
  }, 178);

  // Of the windows in one parent the last is on top
  const siblings = (hwnd: number) => emu.handles.get<WindowInfo>(emu.handles.get<WindowInfo>(hwnd)?.parent ?? 0)?.childList ?? [];
  user.register('BringWindowToTop', 2, () => {
    const hwnd = emu.readArg16(0), wnd = emu.handles.get<WindowInfo>(hwnd), list = siblings(hwnd), at = list.indexOf(hwnd);
    if (!wnd) return 0;
    if (at >= 0 && at < list.length - 1) {
      list.push(...list.splice(at, 1));
      invalidate(wnd, null, true);
      emu.notifyControlOverlays();
    }
    return 1;
  }, 45);
  user.register('GetTopWindow', 2, () => emu.handles.get<WindowInfo>(emu.readArg16(0))?.childList?.[0] ?? 0, 229);
  user.register('GetNextWindow', 4, () => {
    const [hwnd, command] = emu.readPascalArgs16([2, 2]), list = siblings(hwnd), at = list.indexOf(hwnd);
    return at < 0 ? 0 : list[at + (command === GW_HWNDPREV ? -1 : 1)] ?? 0;
  }, 230);

  const enumerate = (windows: number[], callback: number, parameter: number): number => {
    for (const hwnd of windows) {
      if (emu.handles.getType(hwnd) === 'window' && !(emuCallProc16(emu, callback, [[hwnd, 2], [parameter, 4]]) & 0xFFFF)) return 0;
    }
    return 1;
  };
  user.register('EnumWindows', 8, () => { // (callback, parameter)
    const [callback, parameter] = emu.readPascalArgs16([4, 4]);
    return enumerate(childrenOf(emu, 0), callback, parameter);
  }, 54);
  user.register('EnumChildWindows', 10, () => { // (parent, callback, parameter)
    const [parent, callback, parameter] = emu.readPascalArgs16([2, 4, 4]);
    return enumerate(descendantsOf(emu, parent), callback, parameter);
  }, 55);

  const tabbed = (hdc: number, address: number, length: number, count: number, stops: number) => ({
    hdc: wideHandle(hdc), address, length, wide: false, stops: Array.from({ length: stops ? count : 0 }, (_, i) => memory.readI16(stops + i * 2)),
  });
  user.register('TabbedTextOut', 20, () => { // (hdc, x, y, text, length, number of stops, stops, origin of the stops)
    const [hdc, x, y, text, length, count, stops, origin] = emu.readPascalArgs16([2, 2, 2, 4, 2, 2, 4, 2]);
    return tabbedText(emu, tabbed(hdc, text, length, count, stops), { x: x << 16 >> 16, y: y << 16 >> 16, origin: origin << 16 >> 16 });
  }, 196);
  user.register('GetTabbedTextExtent', 14, () => { // (hdc, text, length, number of stops, stops)
    const [hdc, text, length, count, stops] = emu.readPascalArgs16([2, 4, 2, 2, 4]);
    return tabbedText(emu, tabbed(hdc, text, length, count, stops));
  }, 197);
  user.register('GrayString', 22, () => { // (hdc, brush, function, data, length, x, y, width, height)
    const [hdc, , callback, data, length, x, y] = emu.readPascalArgs16([2, 2, 4, 4, 2, 2, 2, 2, 2]);
    grayed(emu, hdc, x << 16 >> 16, y << 16 >> 16, () => {
      if (callback) emuCallProc16(emu, callback, [[hdc, 2], [data, 4], [length, 2]]);
      else emu.callApi('GDI32.DLL:TextOutA', hdc, 0, 0, data, length || memory.cStringLength(data));
    });
    return 1;
  }, 185);
}
