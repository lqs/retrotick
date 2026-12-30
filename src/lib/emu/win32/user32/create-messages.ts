import { isStatusBar, placeStatusBar } from './status-bar';
import { isToolbar } from './toolbar';
import { isPaintedListView } from './scroll-bars';
import { isMdiClient, setUpMdiClient } from './mdi-client';
import { invalidateTree } from '../../update-area';
import type { Emulator } from '../../emulator';
import { createComboParts } from './combo-parts';
import type { WindowInfo } from './types';
import { HCBT_CREATEWND, SIZEOF_RECT, WM_CREATE, WM_NCCALCSIZE, WM_NCCREATE } from '../types';
import { refreshSecondaryWindow } from './top-level';

const SIZEOF_CREATESTRUCT = 48;
const SIZEOF_CBT_CREATEWND = 8;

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
  return prepareCreateStruct(emu, hwnd, wnd, {
    instance: wnd.classInfo.hInstance, menu: wnd.controlId ?? 0,
    title: string(wnd.title), className: string(wnd.classInfo.className),
  });
}

/** Create a control of a dialog. Built-in ones have no procedure to notify. */
export function sendControlCreate(emu: Emulator, hwnd: number, wnd: WindowInfo): void {
  createComboParts(emu, wnd);
  if (isToolbar(wnd) || isPaintedListView(wnd)) wnd.wndProc ||= emu._builtinWndProcA!;
  if (!wnd.wndProc && emu.cbtHooks.length === 0) return;
  const createStruct = announceDialogWindow(emu, hwnd, wnd);
  for (const message of [WM_NCCREATE, WM_CREATE]) {
    if (wnd.wndProc) emu.callWndProc(wnd.wndProc, hwnd, message, 0, createStruct);
  }
}

/** Ask a new window for its client area. With wParam FALSE, lParam is a RECT that holds
 *  the window rectangle and that the procedure shrinks in place. */
export function sendNcCalcSize(emu: Emulator, hwnd: number, wnd: WindowInfo): void {
  const rect = emu.allocHeap(SIZEOF_RECT);
  const corners = [wnd.x, wnd.y, wnd.x + wnd.width, wnd.y + wnd.height];
  corners.forEach((value, i) => emu.memory.writeU32(rect + i * 4, value >>> 0));
  emu.callWndProc(wnd.wndProc, hwnd, WM_NCCALCSIZE, 0, rect);
}

/** Last step of CreateWindowEx: tell the new window about itself and return its handle.
 *  WM_CREATE is a tail call, as programs show modal dialogs from there. */
export function sendCreateMessages(emu: Emulator, hwnd: number, wnd: WindowInfo, createStruct: number): number | undefined {
  createComboParts(emu, wnd);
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
  sendNcCalcSize(emu, hwnd, wnd);
  return emu.tailCallWndProc(wnd.wndProc, hwnd, WM_CREATE, 0, createStruct, ret => {
    console.log(`[WND] WM_CREATE result=${ret} for hwnd=0x${hwnd.toString(16)} class="${wnd.classInfo.className}"`);
    if (ret === -1) {
      emu.handles.free(hwnd);
      return 0;
    }
    if (!wnd.parent) emu.onWindowChange?.(wnd);
    refreshSecondaryWindow(emu, hwnd);
    if (wnd.visible) invalidateTree(emu, wnd);
    return hwnd;
  });
}
