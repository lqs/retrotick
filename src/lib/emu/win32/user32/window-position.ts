import type { Emulator } from '../../emulator';
import { fitWindowCanvas } from '../../emu-window';
import { invalidateTree, placeOf, uncover } from '../../update-area';
import {
  SIZEOF_WINDOWPOS, WM_MOVE, WM_NCCALCSIZE, WM_SIZE, WM_WINDOWPOSCHANGED, WM_WINDOWPOSCHANGING, WS_CHILD,
} from '../types';
import { activateWindow, releaseActivation } from './activation';
import { clampToMinTrackSize, clientInset, clientSize, hasPaintedFrame, standardInset } from './_helpers';
import { isMdiClient, sendTo } from './mdi-client';
import { restack, SWP_NOZORDER } from './stacking';
import { isToolbar } from './toolbar';
import { promoteShownWindow, refreshSecondaryWindow } from './top-level';
import type { WindowInfo } from './types';

export const SWP_NOSIZE = 1, SWP_NOMOVE = 2, SWP_NOREDRAW = 8, SWP_NOACTIVATE = 0x10, SWP_FRAMECHANGED = 0x20;
export const SWP_SHOWWINDOW = 0x40, SWP_HIDEWINDOW = 0x80, SWP_NOSENDCHANGING = 0x400, SWP_NOCLIENTSIZE = 0x800, SWP_NOCLIENTMOVE = 0x1000;
const NOTHING = SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER;

export interface WindowPosition { hwnd: number; after: number; x: number; y: number; cx: number; cy: number; flags: number }

const pair = (low: number, high: number): number => ((high & 0xFFFF) << 16 | (low & 0xFFFF)) >>> 0;

/** Memory for structures, which is used again and again */
const blocks = new WeakMap<Emulator, number[]>(), BLOCK_SIZE = 64;

/** Calls `use` with the address of some memory that holds the given values */
function withValues<T>(emu: Emulator, values: number[], use: (at: number) => T): T {
  const free = blocks.get(emu) ?? [], at = free.pop() ?? emu.allocHeap(BLOCK_SIZE);
  blocks.set(emu, free);
  values.forEach((value, i) => emu.memory.writeU32(at + i * 4, value >>> 0));
  const result = use(at);
  free.push(at);
  return result;
}

/** Whether a window is painted here and not by the page, so that its client area can have any place in it */
const hasOwnArea = (wnd: WindowInfo): boolean => hasPaintedFrame(wnd) || isToolbar(wnd);

/** Ask a window for its client area; the procedure shrinks the rectangle of the window to it.
 *  Top-level windows have either the standard frame, which the page draws, or none. */
export function updateClientArea(emu: Emulator, wnd: WindowInfo): void {
  if (!wnd.wndProc) return;
  const corners = [wnd.x, wnd.y, wnd.x + wnd.width, wnd.y + wnd.height], topLevel = !(wnd.style & WS_CHILD) && !wnd.win16;
  if (topLevel) wnd.shaped = false;
  withValues(emu, corners, at => {
    emu.callWndProc(wnd.wndProc, wnd.hwnd, WM_NCCALCSIZE, 0, at);
    if (topLevel && wnd.width > 0 && wnd.height > 0) wnd.shaped = corners.every((corner, i) => (emu.memory.readU32(at + i * 4) | 0) === corner) && Object.values(standardInset(wnd)).some(space => space > 0);
    if (!(wnd.style & WS_CHILD) || wnd.win16 || wnd.mdiChild || !hasOwnArea(wnd)) return;
    const [left, top, right, bottom] = corners.map((corner, i) => Math.abs((emu.memory.readU32(at + i * 4) | 0) - corner));
    const standard = standardInset(wnd);
    wnd.inset = left === standard.x && top === standard.y && right === standard.right && bottom === standard.bottom ? undefined : { x: left, y: top, right, bottom };
  });
}

/** What DefWindowProc does with WM_NCCALCSIZE */
export function shrinkToClient(emu: Emulator, wnd: WindowInfo, rect: number): void {
  const { x, y, right, bottom } = standardInset(wnd), { memory } = emu;
  const [left, top, farX, farY] = [0, 4, 8, 12].map(offset => memory.readU32(rect + offset) | 0);
  [left + x, top + y, Math.max(left + x, farX - right), Math.max(top + y, farY - bottom)].forEach((value, i) => memory.writeU32(rect + i * 4, value >>> 0));
}

/** What DefWindowProc does with WM_WINDOWPOSCHANGED */
export function reportPlace(emu: Emulator, wnd: WindowInfo, windowPos: number): void {
  const flags = emu.memory.readU32(windowPos + SIZEOF_WINDOWPOS - 4);
  const inset = clientInset(wnd), { cw, ch } = clientSize(wnd);
  if (!(flags & SWP_NOCLIENTMOVE)) sendTo(emu, wnd.hwnd, WM_MOVE, 0, pair(wnd.x + inset.x, wnd.y + inset.y));
  if (!(flags & SWP_NOCLIENTSIZE)) sendTo(emu, wnd.hwnd, WM_SIZE, 0, pair(cw, ch));
}

/** The window and its program agree on a new place: the program may change it in WM_WINDOWPOSCHANGING */
function negotiate(emu: Emulator, wnd: WindowInfo, wanted: WindowPosition): WindowPosition {
  if (!wnd.wndProc || wanted.flags & SWP_NOSENDCHANGING) return wanted;
  const { hwnd, after, x, y, cx, cy, flags } = wanted;
  return withValues(emu, [hwnd, after, x, y, cx, cy, flags], at => {
    emu.callWndProc(wnd.wndProc, hwnd, WM_WINDOWPOSCHANGING, 0, at);
    const value = (index: number) => emu.memory.readU32(at + index * 4);
    return { hwnd, after: value(1), x: value(2) | 0, y: value(3) | 0, cx: value(4) | 0, cy: value(5) | 0, flags: value(6) };
  });
}

/** SetWindowPos, as MoveWindow and EndDeferWindowPos use it too */
export function setWindowPosition(emu: Emulator, wanted: WindowPosition): boolean {
  const { hwnd } = wanted, wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd) return false;
  const isMain = hwnd === emu.mainWindow;
  // A program whose only window is a dialog may mean something else when it makes that one vanish
  if (isMain && !(wanted.flags & SWP_NOSIZE) && (wanted.cx < 2 || wanted.cy < 2)) return true;

  const agreed = negotiate(emu, wnd, wanted);
  let { flags } = agreed;
  const place = placeOf(wnd), before = { x: wnd.x, y: wnd.y, width: wnd.width, height: wnd.height }, wasVisible = wnd.visible;
  const insetBefore = clientInset(wnd), sizeBefore = clientSize(wnd);
  if (!(flags & SWP_NOZORDER)) restack(emu, hwnd, agreed.after);
  if (!(flags & SWP_NOMOVE)) { wnd.x = agreed.x; wnd.y = agreed.y; }
  if (!(flags & SWP_NOSIZE)) {
    const size = wnd.style & WS_CHILD ? { w: agreed.cx, h: agreed.cy } : clampToMinTrackSize(emu, hwnd, wnd, agreed.cx, agreed.cy);
    wnd.width = Math.max(0, size.w);
    wnd.height = Math.max(0, size.h);
  }
  const moved = wnd.x !== before.x || wnd.y !== before.y, resized = wnd.width !== before.width || wnd.height !== before.height;
  if (flags & SWP_SHOWWINDOW) wnd.visible = true;
  if (flags & SWP_HIDEWINDOW) wnd.visible = false;
  const frameChanged = !!(flags & SWP_FRAMECHANGED), shownOrHidden = wnd.visible !== wasVisible;
  if (!moved) flags |= SWP_NOMOVE;
  if (!resized) flags |= SWP_NOSIZE;
  if ((flags & NOTHING) === NOTHING && !frameChanged && !shownOrHidden) return true;

  if (resized || frameChanged) updateClientArea(emu, wnd);
  const inset = clientInset(wnd), size = clientSize(wnd), clientResized = size.cw !== sizeBefore.cw || size.ch !== sizeBefore.ch;
  if (!moved && inset.x === insetBefore.x && inset.y === insetBefore.y) flags |= SWP_NOCLIENTMOVE;
  if (!clientResized) flags |= SWP_NOCLIENTSIZE;

  if (isMain && (resized || frameChanged)) emu.setupCanvasSize(size.cw, size.ch);
  else if (clientResized) fitWindowCanvas(emu, wnd, size.cw, size.ch);
  if (isMain && (resized || frameChanged || moved)) emu.onWindowChange?.(wnd);
  if (shownOrHidden && wnd.visible) promoteShownWindow(emu, hwnd, wnd);
  if (!(flags & SWP_NOREDRAW)) {
    const anew = resized || frameChanged || shownOrHidden || (moved && wnd.style & WS_CHILD);
    if (wnd.visible && anew) invalidateTree(emu, wnd);
    if (place && placeOf(wnd)?.every((edge, side) => edge === place[side]) !== true) uncover(emu, wnd, place);
  }
  if (wnd.style & WS_CHILD || shownOrHidden) emu.notifyControlOverlays();

  if (wnd.wndProc) {
    withValues(emu, [hwnd, agreed.after, wnd.x, wnd.y, wnd.width, wnd.height, flags], at => emu.callWndProc(wnd.wndProc, hwnd, WM_WINDOWPOSCHANGED, 0, at));
  } else if (clientResized && isMdiClient(wnd)) sendTo(emu, hwnd, WM_SIZE, 0, pair(size.cw, size.ch));

  if (wasVisible && !wnd.visible) releaseActivation(emu, hwnd, wnd);
  else if (!wasVisible && wnd.visible && !(flags & SWP_NOACTIVATE) && !(wnd.style & WS_CHILD)) activateWindow(emu, hwnd);
  if (moved || resized) refreshSecondaryWindow(emu, hwnd);
  return true;
}

/** The first WM_SIZE and WM_MOVE */
export function reportFirstPlace(emu: Emulator, wnd: WindowInfo): void {
  const inset = clientInset(wnd), { cw, ch } = clientSize(wnd);
  for (const [message, lParam] of [[WM_SIZE, pair(cw, ch)], [WM_MOVE, pair(wnd.x + inset.x, wnd.y + inset.y)]]) {
    if (wnd.wndProc) emu.callWndProc(wnd.wndProc, wnd.hwnd, message, 0, lParam);
  }
}

export function registerWindowPosition(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL'), arg = (i: number) => emu.readArg(i);
  /** Arguments from the window on: (window, after, x, y, width, height, flags) */
  const position = (first: number): WindowPosition => ({
    hwnd: arg(first), after: arg(first + 1), x: arg(first + 2) | 0, y: arg(first + 3) | 0, cx: arg(first + 4) | 0, cy: arg(first + 5) | 0, flags: arg(first + 6),
  });

  user32.register('SetWindowPos', 7, () => (setWindowPosition(emu, position(0)) ? 1 : 0));
  user32.register('MoveWindow', 6, () => (setWindowPosition(emu, {
    hwnd: arg(0), after: 0, x: arg(1) | 0, y: arg(2) | 0, cx: arg(3) | 0, cy: arg(4) | 0, flags: SWP_NOZORDER | SWP_NOACTIVATE | (arg(5) ? 0 : SWP_NOREDRAW),
  }) ? 1 : 0));

  user32.register('BeginDeferWindowPos', 1, () => emu.handles.alloc('dwp', { entries: [] as WindowPosition[] }));
  user32.register('DeferWindowPos', 8, () => {
    const deferred = emu.handles.get<{ entries: WindowPosition[] }>(arg(0)), entry = position(1);
    if (!deferred?.entries || !emu.handles.get(entry.hwnd)) return 0;
    deferred.entries.push(entry);
    return arg(0);
  });
  user32.register('EndDeferWindowPos', 1, () => {
    const handle = arg(0), deferred = emu.handles.get<{ entries: WindowPosition[] }>(handle);
    if (!deferred?.entries) return 0;
    emu.handles.free(handle);
    for (const entry of deferred.entries) setWindowPosition(emu, entry);
    return 1;
  });
}
