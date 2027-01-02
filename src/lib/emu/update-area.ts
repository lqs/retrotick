import type { Emulator } from './emulator';
import { DESKTOP_WINDOW, WS_CHILD, WS_CLIPCHILDREN } from './win32/types';
import type { WindowInfo } from './win32/user32/types';
import { intersect, isEmpty, type Box } from './rect-list';
import { clientInset, clientSize, shownHeight } from './win32/user32/_helpers';
import { combine, inBoth, inEither, inFirstOnly, move, shapeOf, type Shape } from './win32/gdi32/region-shape';

const client = (wnd: WindowInfo): Shape => {
  const { cw, ch } = clientSize(wnd);
  return shapeOf([[0, 0, cw, ch]]);
};

/** Whether LockWindowUpdate keeps a window from being drawn */
export function isLocked(emu: Emulator, wnd: WindowInfo): boolean {
  if (!emu.lockedWindow) return false;
  if (emu.lockedWindow === DESKTOP_WINDOW) return true;
  for (let at: WindowInfo | null | undefined = wnd; at; at = at.parent ? emu.handles.get<WindowInfo>(at.parent) : null) if (at.hwnd === emu.lockedWindow) return true;
  return false;
}

/** Whether a window gets WM_PAINT */
export const mustPaint = (emu: Emulator, wnd: WindowInfo | null | undefined): wnd is WindowInfo => !!wnd?.needsPaint && !isLocked(emu, wnd);

/** LockWindowUpdate: what would have been drawn meanwhile is painted afterwards */
export function lockUpdate(emu: Emulator, hwnd: number): boolean {
  if (hwnd && (emu.lockedWindow || (hwnd !== DESKTOP_WINDOW && !emu.handles.get(hwnd)))) return false;
  emu.lockedWindow = hwnd;
  return true;
}

/** Mark a window to be painted, all of it or only the given area of its client area */
export function invalidate(wnd: WindowInfo, area: Shape | null = null, erase = false): void {
  if (!area) wnd.invalid = undefined;
  else if (!wnd.needsPaint) wnd.invalid = area;
  else if (wnd.invalid) wnd.invalid = combine(wnd.invalid, area, inEither);
  if (!area || area.length || wnd.needsPaint) wnd.needsPaint = true;
  if (erase) wnd.needsErase = true;
  if (erase && !area && wnd.style & WS_CHILD) wnd.needsFrame = true;
}

/** The area still to be painted, including what the WM_PAINT being handled is for */
export function updateArea(wnd: WindowInfo): Shape {
  const pending = wnd.needsPaint ? wnd.invalid ?? client(wnd) : [];
  const all = wnd.due ? combine(wnd.due, pending, inEither) : pending;
  const { cw, ch } = clientSize(wnd);
  return all.map((box): Box => intersect(box, [0, 0, cw, ch])).filter(box => !isEmpty(box));
}

/** WM_PAINT is on its way: it is sent once, whether or not the program validates the window */
export function takePaint(wnd: WindowInfo): void {
  wnd.due = updateArea(wnd);
  wnd.needsPaint = false;
  wnd.invalid = undefined;
}

export function validate(wnd: WindowInfo, area: Shape | null = null): void {
  const left = area ? combine(updateArea(wnd), area, inFirstOnly) : [];
  const waiting = wnd.needsPaint;
  wnd.due = !waiting && left.length ? left : undefined;
  wnd.needsPaint = waiting && left.length > 0;
  wnd.invalid = wnd.needsPaint ? left : undefined;
  if (!left.length) wnd.needsErase = false;
}

/** A window came to light, or to another place: paint it and all that is in it */
export function invalidateTree(emu: Emulator, wnd: WindowInfo): void {
  invalidate(wnd, null, true);
  for (const hwnd of wnd.childList ?? []) {
    const child = emu.handles.get<WindowInfo>(hwnd);
    if (child?.visible) invalidateTree(emu, child);
  }
}

/** Which child windows are marked along with a window; by default those of a window that draws over them */
export type WithChildren = 'all' | 'none' | 'default';

/** Calls `mark` for a window and the child windows that go with it, with the part of the area in each */
export function eachMarked(
  emu: Emulator, wnd: WindowInfo, area: Shape | null, children: WithChildren, mark: (wnd: WindowInfo, area: Shape | null) => void,
): void {
  mark(wnd, area);
  if (children === 'none' || (children === 'default' && wnd.style & WS_CLIPCHILDREN)) return;
  for (const hwnd of wnd.childList ?? []) {
    const child = emu.handles.get<WindowInfo>(hwnd);
    if (!child?.visible || !(child.style & WS_CHILD)) continue;
    const inset = clientInset(child), place: Shape = [[child.x, child.y, child.x + child.width, child.y + shownHeight(child)]];
    const part = area && combine(area, place, inBoth);
    if (!part || part.length) eachMarked(emu, child, part && move(part, -child.x - inset.x, -child.y - inset.y), children, mark);
  }
}

/** Where a window is in its parent, to be told to `uncover` when it goes away from there */
export const placeOf = (wnd: WindowInfo): Box | null =>
  (wnd.visible && wnd.style & WS_CHILD ? [wnd.x, wnd.y, wnd.x + wnd.width, wnd.y + shownHeight(wnd)] : null);

/** Paint what a child window was in front of */
export function uncover(emu: Emulator, wnd: WindowInfo, place: Box | null): void {
  const parent = place && wnd.parent ? emu.handles.get<WindowInfo>(wnd.parent) : null;
  if (!parent || !place) return;
  invalidate(parent, shapeOf([place]), true);
  for (const hwnd of parent.childList ?? []) {
    const sibling = hwnd !== wnd.hwnd && emu.handles.get<WindowInfo>(hwnd);
    if (!sibling || !sibling.visible) continue;
    const part = intersect(place, [sibling.x, sibling.y, sibling.x + sibling.width, sibling.y + shownHeight(sibling)]);
    if (!isEmpty(part)) invalidateTree(emu, sibling);
  }
}
