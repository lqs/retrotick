import { isStatusBar, placeStatusBar } from './status-bar';
import { isToolbar } from './toolbar';
import { isPaintedListView } from './scroll-bars';
import { isMdiClient, setUpMdiClient } from './mdi-client';
import { invalidateTree } from '../../update-area';
import { classNameOf } from './_helpers';
import type { Emulator } from '../../emulator';
import { loadStaticImage } from './static-images';
import { createComboParts } from './combo-parts';
import type { WindowInfo } from './types';
import { HCBT_CREATEWND, WM_CREATE, WM_NCCREATE, WS_CHILD, WS_POPUP } from '../types';
import { refreshSecondaryWindow } from './top-level';
import { reportFirstPlace, updateClientArea } from './window-position';

const SIZEOF_CREATESTRUCT = 48, OFFSET_INSTANCE = 4;
const SIZEOF_CBT_CREATEWND = 8;

/** Whether the procedure of a window is one of those made here */
const isBuiltin = (emu: Emulator, { wndProc }: WindowInfo): boolean => !wndProc || wndProc === emu._builtinWndProcA || wndProc === emu._builtinWndProcW;

interface CreateParams { param?: number; instance?: number; menu?: number; title: number; className: number }

/** Describe a new window in a CREATESTRUCT and show it to the CBT hooks, which may
 *  subclass the window before it gets its first message. */
export function prepareCreateStruct(emu: Emulator, hwnd: number, wnd: WindowInfo, params: CreateParams): number {
  const createStruct = emu.allocHeap(SIZEOF_CREATESTRUCT);
  [
    params.param ?? 0, params.instance ?? 0, params.menu ?? 0, wnd.parent,
    wnd.height, wnd.width, wnd.y, wnd.x, wnd.style, params.title, params.className, wnd.exStyle,
  ].forEach((value, i) => emu.memory.writeU32(createStruct + i * 4, value >>> 0));
  if (emu.cbtHooks.length > 0) {
    const cbtStruct = emu.allocHeap(SIZEOF_CBT_CREATEWND);
    emu.memory.writeU32(cbtStruct, createStruct);
    emu.memory.writeU32(cbtStruct + 4, 0); // hwndInsertAfter
    for (const hook of emu.cbtHooks) emu.callCallback(hook.lpfn, [HCBT_CREATEWND, hwnd, cbtStruct]);
  }
  return createStruct;
}

/** The same for a window made from a dialog template, with strings that only exist in JS */
export function announceDialogWindow(emu: Emulator, hwnd: number, wnd: WindowInfo): number {
  const string = (text: string) => {
    const addr = emu.allocHeap(text.length * 2 + 1);
    emu.memory.writeCString(addr, text);
    return addr;
  };
  if (!(wnd.style & (WS_CHILD | WS_POPUP))) wnd.owesFirstPlace = true;
  return prepareCreateStruct(emu, hwnd, wnd, {
    instance: wnd.classInfo.hInstance, menu: wnd.controlId ?? 0,
    title: string(wnd.title), className: string(classNameOf(wnd)),
  });
}

/** Create a control of a dialog. Built-in ones have no procedure to notify. */
export function sendControlCreate(emu: Emulator, hwnd: number, wnd: WindowInfo): void {
  createComboParts(emu, wnd);
  if (isToolbar(wnd) || isPaintedListView(wnd)) wnd.wndProc ||= emu._builtinWndProcA!;
  if (!wnd.wndProc && emu.cbtHooks.length === 0) return;
  const createStruct = announceDialogWindow(emu, hwnd, wnd);
  if (wnd.wndProc) emu.callWndProc(wnd.wndProc, hwnd, WM_NCCREATE, 0, createStruct);
  updateClientArea(emu, wnd);
  if (wnd.wndProc) emu.callWndProc(wnd.wndProc, hwnd, WM_CREATE, 0, createStruct);
  if (!isBuiltin(emu, wnd)) reportFirstPlace(emu, wnd);
}

/** Last step of CreateWindowEx: tell the new window about itself and return its handle.
 *  WM_CREATE is a tail call, as programs show modal dialogs from there. */
export function sendCreateMessages(emu: Emulator, hwnd: number, wnd: WindowInfo, createStruct: number): number | undefined {
  createComboParts(emu, wnd);
  loadStaticImage(emu, wnd, emu.memory.readU32(createStruct + OFFSET_INSTANCE), wnd.title);
  if (isMdiClient(wnd)) {
    setUpMdiClient(emu, wnd, createStruct);
    wnd.wndProc ||= emu._builtinWndProcA!; // paints the background
  }
  if (isStatusBar(wnd)) {
    placeStatusBar(emu, wnd);
    wnd.wndProc ||= emu._builtinWndProcA!;
  }
  if (isToolbar(wnd) || isPaintedListView(wnd)) wnd.wndProc ||= emu._builtinWndProcA!;
  // The WM_NCCREATE handler may subclass the window, so read wndProc anew each time
  emu.callWndProc(wnd.wndProc, hwnd, WM_NCCREATE, 0, createStruct);
  updateClientArea(emu, wnd);
  return emu.tailCallWndProc(wnd.wndProc, hwnd, WM_CREATE, 0, createStruct, ret => {
    console.log(`[WND] WM_CREATE result=${ret} for hwnd=0x${hwnd.toString(16)} class="${wnd.classInfo.className}"`);
    if (ret === -1) {
      emu.handles.free(hwnd);
      return 0;
    }
    if (!(wnd.style & (WS_CHILD | WS_POPUP))) wnd.owesFirstPlace = true;
    else if (!isBuiltin(emu, wnd)) reportFirstPlace(emu, wnd);
    if (!wnd.parent) emu.onWindowChange?.(wnd);
    refreshSecondaryWindow(emu, hwnd);
    if (wnd.visible) invalidateTree(emu, wnd);
    return hwnd;
  });
}
