import type { Emulator } from '../../emulator';
import { invalidateTree } from '../../update-area';
import type { WindowInfo } from './types';
import { WS_CHILD, WS_POPUP } from '../types';

/**
 * hWndParent of a non-WS_CHILD window names its owner. An owner with no area of
 * its own (the hidden application window some frameworks create) never appears
 * on screen, so the windows it owns are the program's real top-level windows.
 */
export function hasVisibleOwner(emu: Emulator, wnd: WindowInfo): boolean {
  if (!wnd.parent) return false;
  const owner = emu.handles.get<WindowInfo>(wnd.parent);
  return !!owner && owner.width > 0 && owner.height > 0;
}

function canBeMain(emu: Emulator, wnd: WindowInfo): boolean {
  return wnd.visible && wnd.width > 0 && wnd.height > 0
    && !(wnd.style & WS_CHILD) && !hasVisibleOwner(emu, wnd);
}

/** Make a window that has just been shown the main window when there is none. */
export function promoteShownWindow(emu: Emulator, hwnd: number, wnd: WindowInfo): void {
  if (hwnd === emu.mainWindow || !canBeMain(emu, wnd)) return;
  if (emu.mainWindow === 0) {
    emu.promoteToMainWindow(hwnd, wnd);
    return;
  }
  // The owner is back, whose place one of its windows had taken
  if (emu.handles.get<WindowInfo>(emu.mainWindow)?.parent === hwnd) {
    emu.promoteToMainWindow(hwnd, wnd);
    return;
  }
  if (wnd.style & WS_POPUP) return;
  // Replace a main window only if it is hidden or has no area: a visible
  // splash screen keeps its place until it goes away.
  const main = emu.handles.get<WindowInfo>(emu.mainWindow);
  if (!main || !main.visible || main.width === 0 || main.height === 0) {
    emu.promoteToMainWindow(hwnd, wnd);
  }
}

/** When the main window, such as a splash screen, is gone, the topmost of those that were shown beside it takes its place */
export function promoteRemaining(emu: Emulator): void {
  let topmost: WindowInfo | null = null;
  for (const [, wnd] of emu.handles.findByType<WindowInfo>('window')) {
    if (wnd && wnd.wndProc && canBeMain(emu, wnd) && !isModalDialog(emu, wnd.hwnd) && (!topmost || !(wnd.style & WS_POPUP) || topmost.style & WS_POPUP)) topmost = wnd;
  }
  if (!topmost) return;
  emu.promoteToMainWindow(topmost.hwnd, topmost);
  invalidateTree(emu, topmost); // it was drawn elsewhere before
}

/** The windows a window owns stay on the screen when it is hidden: the topmost of them becomes the main window */
export function promoteOwnedWindow(emu: Emulator, owner: number): void {
  let topmost: WindowInfo | null = null;
  for (const [, wnd] of emu.handles.findByType<WindowInfo>('window')) {
    if (wnd && wnd.parent === owner && wnd.visible && !wnd.minimized && wnd.width > 0 && wnd.height > 0 && !(wnd.style & WS_CHILD) && wnd.wndProc) topmost = wnd;
  }
  if (topmost) emu.promoteToMainWindow(topmost.hwnd, topmost);
}

/**
 * True for a visible top-level window other than the main window.
 * The UI gives each of these its own drawing surface. Modal dialogs
 * run by DialogBox have a separate presentation and are left out.
 */
export function isSecondaryWindow(emu: Emulator, hwnd: number, wnd: WindowInfo): boolean {
  return hwnd !== emu.mainWindow && emu.mainWindow !== 0
    && wnd.visible && !wnd.minimized && wnd.width > 0 && wnd.height > 0
    && !(wnd.style & WS_CHILD) && !!wnd.wndProc
    && !isModalDialog(emu, hwnd);
}

/** Whether DialogBox runs this window; the UI shows it without a drawing surface */
export function isModalDialog(emu: Emulator, hwnd: number): boolean {
  return emu.dialogState?.hwnd === hwnd || emu._dialogStack.some(d => d.dialogState.hwnd === hwnd);
}

/** Whether a window is a modal dialog or a control somewhere in one */
export function isInModalDialog(emu: Emulator, wnd: WindowInfo): boolean {
  for (let at: WindowInfo | null | undefined = wnd; at; at = at.style & WS_CHILD ? emu.handles.get<WindowInfo>(at.parent) : null) if (isModalDialog(emu, at.hwnd)) return true;
  return false;
}

/** The secondary top-level windows in creation order (the last one is on top). */
export function secondaryWindows(emu: Emulator): WindowInfo[] {
  const out: WindowInfo[] = [];
  for (const [hwnd, wnd] of emu.handles.findByType<WindowInfo>('window')) {
    if (wnd && isSecondaryWindow(emu, hwnd, wnd)) out.push(wnd);
  }
  return out;
}

/** The top-level window that hwnd is, or is a descendant of */
export function topLevelOf(emu: Emulator, hwnd: number): WindowInfo | null {
  let cur = emu.handles.get<WindowInfo>(hwnd);
  while (cur && (cur.style & WS_CHILD)) cur = emu.handles.get<WindowInfo>(cur.parent);
  return cur ?? null;
}

/** Update the UI after a change to a secondary window or something inside one */
export function refreshSecondaryWindow(emu: Emulator, hwnd: number): void {
  const top = topLevelOf(emu, hwnd);
  if (top && isSecondaryWindow(emu, top.hwnd, top)) emu.notifyControlOverlays();
}
