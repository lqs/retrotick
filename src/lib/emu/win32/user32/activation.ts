import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import {
  WM_ACTIVATE, WM_ACTIVATEAPP, WM_KILLFOCUS, WM_SETFOCUS,
  WA_ACTIVE, WA_INACTIVE, WS_CHILD, WS_DISABLED,
} from '../types';
import { topLevelOf } from './top-level';

function send(emu: Emulator, hwnd: number, msg: number, wParam: number, lParam: number): void {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (wnd?.wndProc) emu.callWndProc(wnd.wndProc, hwnd, msg, wParam, lParam);
}

/** Is a window one of the children of another, or of those? */
export function isInside(emu: Emulator, hwnd: number, ancestor: number): boolean {
  for (let wnd = emu.handles.get<WindowInfo>(hwnd); wnd && wnd.style & WS_CHILD; wnd = emu.handles.get<WindowInfo>(wnd.parent)) if (wnd.parent === ancestor) return true;
  return false;
}

/** Make a top-level window the active one; returns the previously active window */
export function activateWindow(emu: Emulator, hwnd: number): number {
  const prev = emu.activeWindow;
  if (hwnd === prev) return prev;
  emu.activeWindow = hwnd;
  if (prev) send(emu, prev, WM_ACTIVATE, WA_INACTIVE, hwnd);
  else send(emu, hwnd, WM_ACTIVATEAPP, 1, 0);
  // The window being deactivated may have activated another one
  if (emu.activeWindow === hwnd) send(emu, hwnd, WM_ACTIVATE, WA_ACTIVE, prev);
  return prev;
}

/** Text fields are typed into through the browser, so its focus goes along */
function focusField(emu: Emulator, hwnd: number): void {
  const active = typeof document === 'undefined' ? null : document.activeElement;
  const field = emu.handles.get<WindowInfo>(hwnd)?.domInput;
  if (field) {
    if (field !== active) field.focus();
  } else if (active && active === emu.handles.get<WindowInfo>(emu.focusedWindow)?.domInput) (active as HTMLElement).blur();
}

/** Move the keyboard focus; returns the window that had it */
export function setFocus(emu: Emulator, hwnd: number): number {
  const prev = emu.focusedWindow;
  hwnd = emu.handles.get<WindowInfo>(hwnd)?.comboEdit ?? hwnd; // a combo box passes it on
  focusField(emu, hwnd);
  if (hwnd === prev) return prev;
  const top = hwnd ? topLevelOf(emu, hwnd) : null;
  if (top?.visible && top.hwnd !== emu.activeWindow) activateWindow(emu, top.hwnd);
  const old = emu.focusedWindow;
  if (old === hwnd) return prev;
  emu.focusedWindow = hwnd;
  if (old) send(emu, old, WM_KILLFOCUS, hwnd, 0);
  // The window losing the focus may have moved it elsewhere
  if (hwnd && emu.focusedWindow === hwnd) send(emu, hwnd, WM_SETFOCUS, old, 0);
  return prev;
}

/** A window was hidden or destroyed: hand its activation and focus on */
export function releaseActivation(emu: Emulator, hwnd: number, wnd: WindowInfo): void {
  if (wnd.style & WS_CHILD) {
    if (emu.focusedWindow === hwnd || isInside(emu, emu.focusedWindow, hwnd)) setFocus(emu, wnd.parent);
    return;
  }
  if (emu.focusedWindow && topLevelOf(emu, emu.focusedWindow)?.hwnd === hwnd) emu.focusedWindow = 0;
  if (emu.activeWindow !== hwnd) return;
  const next = [wnd.parent, emu.mainWindow].find(h => {
    const w = h && h !== hwnd ? emu.handles.get<WindowInfo>(h) : null;
    return !!w && w.visible && w.width > 0 && !(w.style & WS_DISABLED);
  });
  if (next) activateWindow(emu, next);
  else emu.activeWindow = 0;
}
