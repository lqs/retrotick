import type { Emulator } from '../../emulator';
import { invalidate, invalidateTree, placeOf, uncover } from '../../update-area';
import { SC_MAXIMIZE, SC_MINIMIZE, SC_RESTORE, WM_SHOWWINDOW, WM_SIZE, WS_CHILD, WS_POPUP } from '../types';
import { activateWindow, releaseActivation } from './activation';
import { workArea } from './monitors';
import { clampToMinTrackSize, clientSize, getNonClientMetrics } from './_helpers';
import { activateChild, changeState, isMdiClient } from './mdi-client';
import { promoteOwnedWindow, promoteShownWindow, refreshSecondaryWindow } from './top-level';
import type { WindowInfo } from './types';
import { reportFirstPlace, setWindowPosition, SWP_NOACTIVATE } from './window-position';
import { SWP_NOZORDER } from './stacking';

const SW_HIDE = 0, SW_SHOWNORMAL = 1, SW_SHOWMINIMIZED = 2, SW_MAXIMIZE = 3, SW_SHOWNOACTIVATE = 4, SW_SHOW = 5;
const SW_MINIMIZE = 6, SW_SHOWMINNOACTIVE = 7, SW_SHOWNA = 8, SW_RESTORE = 9, SW_SHOWDEFAULT = 10, SW_FORCEMINIMIZE = 11;
const MINIMIZING = [SW_MINIMIZE, SW_SHOWMINIMIZED, SW_SHOWMINNOACTIVE, SW_FORCEMINIMIZE], RESTORING = [SW_RESTORE, SW_SHOWNORMAL, SW_SHOWDEFAULT];
const SIZE_RESTORED = 0, SIZE_MINIMIZED = 1, SIZE_MAXIMIZED = 2;
const WPF_RESTORETOMAXIMIZED = 2;
const SIZEOF_WINDOWPLACEMENT = 44, NO_POSITION = -1;
/** Height of the bar at the lower edge of the desktop */
export const TASKBAR_HEIGHT = 30;

/** Where a window is when it is neither minimized nor maximized */
const normalPlace = (wnd: WindowInfo) => (wnd.maximized || wnd.minimized ? wnd._preMaxRect : undefined) ?? { x: wnd.x, y: wnd.y, w: wnd.width, h: wnd.height };

/** Size of the client area of a maximized window: it fills the screen down to the bar, its borders are outside */
export function maximizedClient(wnd: WindowInfo, screenWidth: number, screenHeight: number): { w: number; h: number } {
  const { captionH, menuH } = getNonClientMetrics(wnd.style, wnd.hMenu !== 0, wnd.win16, wnd.shaped);
  return { w: screenWidth, h: screenHeight - captionH - menuH - TASKBAR_HEIGHT };
}

/** Minimize, maximize or restore a top-level window; false when it is that way already */
export function changeTopLevelState(emu: Emulator, wnd: WindowInfo, command: number): boolean {
  if (command === SC_RESTORE && wnd.minimized && wnd.restoreMaximized) command = SC_MAXIMIZE;
  if (command === SC_MAXIMIZE ? wnd.maximized : command === SC_MINIMIZE ? wnd.minimized : !wnd.maximized && !wnd.minimized) return false;
  if (!wnd.maximized && !wnd.minimized) wnd._preMaxRect = normalPlace(wnd);
  if (command === SC_MINIMIZE) wnd.restoreMaximized = wnd.maximized;
  const { x, y, w, h } = wnd._preMaxRect ?? normalPlace(wnd);
  wnd.minimized = command === SC_MINIMIZE;
  wnd.maximized = command === SC_MAXIMIZE;
  if (command === SC_MAXIMIZE) {
    const client = maximizedClient(wnd, emu.screenWidth, emu.screenHeight);
    const { bw, captionH, menuH } = getNonClientMetrics(wnd.style, wnd.hMenu !== 0, wnd.win16, wnd.shaped);
    [wnd.x, wnd.y, wnd.width, wnd.height] = [-bw, -bw, client.w + 2 * bw, client.h + captionH + menuH + 2 * bw];
  } else if (command === SC_RESTORE) [wnd.x, wnd.y, wnd.width, wnd.height] = [x, y, w, h];
  return true;
}

/** Bring what the user sees and, when it has `changed`, what the program knows in step with the window */
function announceSize(emu: Emulator, wnd: WindowInfo, changed = true): void {
  const { cw, ch } = clientSize(wnd);
  if (wnd.hwnd === emu.mainWindow && wnd.visible && wnd.width > 0 && wnd.height > 0) {
    if (!wnd.minimized) emu.setupCanvasSize(cw, ch);
    emu.onWindowChange?.(wnd);
  }
  if (wnd.owesFirstPlace && wnd.visible) {
    wnd.owesFirstPlace = false;
    if (!changed) { reportFirstPlace(emu, wnd); return; }
  } else if (!changed) return;
  const how = wnd.minimized ? SIZE_MINIMIZED : wnd.maximized ? SIZE_MAXIMIZED : SIZE_RESTORED;
  emu.callWndProc(wnd.wndProc, wnd.hwnd, WM_SIZE, how, wnd.minimized ? 0 : ((ch & 0xFFFF) << 16) | (cw & 0xFFFF));
}

/** What DefWindowProc does with the commands of the system menu */
export function systemStateCommand(emu: Emulator, wnd: WindowInfo, command: number): void {
  if (wnd.style & WS_CHILD || !changeTopLevelState(emu, wnd, command)) return;
  announceSize(emu, wnd);
  if (!wnd.minimized && wnd.visible) invalidateTree(emu, wnd);
  refreshSecondaryWindow(emu, wnd.hwnd);
}

export function showWindow(emu: Emulator, hwnd: number, how: number): number {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd) return 0;
  const wasVisible = wnd.visible, place = placeOf(wnd), topLevel = !(wnd.style & WS_CHILD);
  // Nothing happens to a window that is already as it should be, except that it becomes active
  if (!wasVisible && how === SW_HIDE) return 0;
  if (wasVisible && !wnd.minimized && (how === SW_SHOW || how === SW_SHOWNA)) {
    if (how === SW_SHOW && topLevel) activateWindow(emu, hwnd);
    return 1;
  }
  const client = emu.handles.get<WindowInfo>(wnd.parent);
  const command = how === SW_MAXIMIZE ? SC_MAXIMIZE : MINIMIZING.includes(how) ? SC_MINIMIZE : RESTORING.includes(how) ? SC_RESTORE : 0;
  if (command && client && isMdiClient(client)) {
    changeState(emu, client, wnd, command);
    if (command !== SC_MINIMIZE) activateChild(emu, client, hwnd);
    return wasVisible ? 1 : 0;
  }
  const noActivate = how === SW_SHOWNOACTIVATE || how === SW_SHOWMINNOACTIVE || how === SW_SHOWNA;
  wnd.visible = how !== SW_HIDE;
  const stateCommand = command || (how === SW_SHOWNOACTIVATE ? SC_RESTORE : 0), changed = topLevel && !!stateCommand && changeTopLevelState(emu, wnd, stateCommand);
  if (wasVisible && !changed && wnd.visible) {
    if (topLevel && !noActivate && !wnd.minimized) activateWindow(emu, hwnd);
    return 1;
  }

  promoteShownWindow(emu, hwnd, wnd);
  // When the main window, such as a splash screen, is hidden, the next overlapped window takes its place
  if (!wnd.visible && hwnd === emu.mainWindow && (wnd.style & WS_POPUP)) {
    emu.mainWindow = 0;
    for (const [other, candidate] of emu.handles.findByType<WindowInfo>('window')) {
      if (candidate?.visible && candidate.width > 0 && candidate.height > 0 && !(candidate.style & (WS_CHILD | WS_POPUP)) && candidate.wndProc) {
        emu.promoteToMainWindow(other, candidate);
        break;
      }
    }
    if (!emu.mainWindow) promoteOwnedWindow(emu, hwnd);
  }

  if (wnd.visible !== wasVisible) emu.callWndProc(wnd.wndProc, hwnd, WM_SHOWWINDOW, wnd.visible ? 1 : 0, 0);
  announceSize(emu, wnd, changed);
  if (wnd.visible) {
    if (topLevel && !noActivate && !wnd.minimized) activateWindow(emu, hwnd);
    if (wasVisible) invalidate(wnd, null, true); else invalidateTree(emu, wnd);
  } else {
    uncover(emu, wnd, place);
    if (wasVisible) releaseActivation(emu, hwnd, wnd);
  }
  if (hwnd !== emu.mainWindow && (changed || wnd.visible !== wasVisible)) emu.notifyControlOverlays();
  return wasVisible ? 1 : 0;
}

export interface Placement { flags: number; show: number; minimized: [number, number]; maximized: [number, number]; normal: [number, number, number, number] }

export function windowPlacement(wnd: WindowInfo): Placement {
  const { x, y, w, h } = normalPlace(wnd);
  return {
    flags: wnd.minimized && wnd.restoreMaximized ? WPF_RESTORETOMAXIMIZED : 0,
    show: wnd.minimized ? SW_SHOWMINIMIZED : wnd.maximized ? SW_MAXIMIZE : SW_SHOWNORMAL,
    minimized: [NO_POSITION, NO_POSITION], maximized: [NO_POSITION, NO_POSITION], normal: [x, y, x + w, y + h],
  };
}

/** A place that is not on the screen, as stored with a larger one, is moved to its edge */
export function ontoScreen(emu: Emulator, [x, y, right, bottom]: Placement['normal']): Placement['normal'] {
  const [left, top, end, floor] = workArea(emu), width = right - x, height = bottom - y;
  const into = (from: number, size: number, low: number, high: number) => (from + size <= low ? low : from >= high ? high - size : from);
  const at = [into(x, width, left, end), into(y, height, top, floor)];
  return [at[0], at[1], at[0] + width, at[1] + height];
}

export function setWindowPlacement(emu: Emulator, wnd: WindowInfo, { flags, show, normal }: Placement): void {
  const [x, y, right, bottom] = wnd.style & WS_CHILD ? normal : ontoScreen(emu, normal);
  const isEmpty = right <= x || bottom <= y; // programs give this at their first start, and mean no change
  const { w, h } = wnd.style & WS_CHILD ? { w: right - x, h: bottom - y } : clampToMinTrackSize(emu, wnd.hwnd, wnd, right - x, bottom - y);
  if (!isEmpty && (wnd.minimized || wnd.maximized)) wnd._preMaxRect = { x, y, w, h };
  else if (!isEmpty) setWindowPosition(emu, { hwnd: wnd.hwnd, after: 0, x, y, cx: w, cy: h, flags: SWP_NOZORDER | SWP_NOACTIVATE });
  showWindow(emu, wnd.hwnd, show);
  if (wnd.minimized) wnd.restoreMaximized = !!(flags & WPF_RESTORETOMAXIMIZED);
}

export function registerShowWindow(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL'), { memory } = emu;
  for (const name of ['ShowWindow', 'ShowWindowAsync']) user32.register(name, 2, () => showWindow(emu, emu.readArg(0), emu.readArg(1)));
  const target = () => (emu.readArg(1) ? emu.handles.get<WindowInfo>(emu.readArg(0)) : null);

  user32.register('GetWindowPlacement', 2, () => {
    const wnd = target();
    if (!wnd) return 0;
    const { flags, show, minimized, maximized, normal } = windowPlacement(wnd);
    [SIZEOF_WINDOWPLACEMENT, flags, show, ...minimized, ...maximized, ...normal].forEach((value, i) => memory.writeU32(emu.readArg(1) + i * 4, value >>> 0));
    return 1;
  });
  user32.register('SetWindowPlacement', 2, () => {
    const wnd = target();
    if (!wnd) return 0;
    const [flags, show, ...places] = Array.from({ length: 10 }, (_, i) => memory.readU32(emu.readArg(1) + 4 + i * 4) | 0);
    setWindowPlacement(emu, wnd, { flags, show, minimized: [places[0], places[1]], maximized: [places[2], places[3]], normal: [places[4], places[5], places[6], places[7]] });
    return 1;
  });
}
