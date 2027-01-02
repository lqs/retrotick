import { updateClientArea } from './window-position';
import type { Emulator } from '../../emulator';
import { invalidateTree, placeOf, uncover } from '../../update-area';
import {
  CW_USEDEFAULT, MF_CHECKED, MF_SEPARATOR, WM_CHILDACTIVATE, SC_RESTORE, SC_MAXIMIZE, SC_MINIMIZE, WM_CREATE, WM_MDIACTIVATE, WM_MDICASCADE, WM_MDICREATE,
  WM_MDIDESTROY, WM_MDIGETACTIVE, WM_MDIICONARRANGE, WM_MDIMAXIMIZE, WM_MDINEXT, WM_MDIREFRESHMENU, WM_MDIRESTORE, WM_MDISETMENU,
  WM_MDITILE, WM_MOVE, WM_NCACTIVATE, WM_NCCREATE, WM_SIZE, WS_CAPTION, WS_CHILD, WS_CLIPSIBLINGS, WS_MAXIMIZE, WS_MINIMIZE, WS_OVERLAPPEDWINDOW,
  WS_VISIBLE,
} from '../types';
import { clientSize, getNonClientMetrics } from './_helpers';
import { setFocus } from './activation';
import { prepareCreateStruct } from './create-messages';
import { destroyWindow } from './destroy-window';
import { getMenu } from './menu-data';
import { menuBarChanged } from './menu-bar';
import { restack } from './stacking';
import type { WindowInfo } from './types';

const MDIS_ALLCHILDSTYLES = 1, MDITILE_HORIZONTAL = 1;
const SIZE_RESTORED = 0, SIZE_MINIMIZED = 1, SIZE_MAXIMIZED = 2;
const ICON_WIDTH = 160, ICON_SPACE = 2;
/** The menu of windows has room for this many */
const MAX_LISTED = 9;

export const isMdiClient = (wnd: WindowInfo | null | undefined): boolean =>
  (wnd?.classInfo.baseClassName ?? wnd?.classInfo.className ?? '').toUpperCase() === 'MDICLIENT';

const get = (emu: Emulator, hwnd: number): WindowInfo | null => emu.handles.get<WindowInfo>(hwnd) ?? null;

export function sendTo(emu: Emulator, hwnd: number, message: number, wParam: number, lParam: number): number {
  const wnd = get(emu, hwnd);
  if (!wnd) return 0;
  return (wnd.wndProc ? emu.callWndProc(wnd.wndProc, hwnd, message, wParam, lParam) : emu._handleBuiltinMessage?.(hwnd, message, wParam, lParam)) ?? 0;
}

/** The windows in an MDI client, in the order they were opened */
const childrenOf = (emu: Emulator, client: WindowInfo): WindowInfo[] =>
  [...client.childList ?? []].sort((a, b) => a - b).map(hwnd => get(emu, hwnd)).filter(wnd => !!wnd);

const frameOf = (emu: Emulator, client: WindowInfo): WindowInfo | null => get(emu, client.parent);

/** The maximized window has no title bar of its own: the frame names it, and its menu bar has the buttons */
function showInFrame(emu: Emulator, client: WindowInfo): void {
  const frame = frameOf(emu, client), active = get(emu, client.mdiActiveChild ?? 0);
  if (!frame) return;
  client.mdiFrameTitle ??= frame.title;
  const title = active?.maximized && active.title ? `${client.mdiFrameTitle} - [${active.title}]` : client.mdiFrameTitle;
  if (frame.title !== title) {
    frame.title = title;
    if (frame.hwnd === emu.mainWindow) emu.onWindowChange?.(frame);
  }
  emu.onMenuChanged?.();
}

export function setFrameTitle(emu: Emulator, client: WindowInfo, title: string): void {
  client.mdiFrameTitle = title;
  showInFrame(emu, client);
}

/** List the windows at the end of the menu that the program chose for it */
export function refreshWindowMenu(emu: Emulator, client: WindowInfo): void {
  const children = childrenOf(emu, client), first = client.mdiFirstId ?? 0;
  children.forEach((child, i) => { child.controlId = first + i; });
  const menu = getMenu(emu, client.mdiWindowMenu ?? 0);
  if (menu) {
    if (client.mdiMenuItems) menu.items = menu.items.filter(item => !client.mdiMenuItems!.includes(item));
    const plain = { hSubMenu: 0, itemData: 0, hBmpItem: 0 };
    client.mdiMenuItems = children.slice(0, MAX_LISTED).map((child, i) => (
      { ...plain, id: first + i, text: `&${i + 1} ${child.title}`, flags: child.hwnd === client.mdiActiveChild ? MF_CHECKED : 0 }));
    if (children.length) client.mdiMenuItems.unshift({ ...plain, id: 0, text: '', flags: MF_SEPARATOR });
    menu.items.push(...client.mdiMenuItems);
  }
  showInFrame(emu, client);
}

function put(emu: Emulator, wnd: WindowInfo, x: number, y: number, width: number, height: number, how = SIZE_RESTORED): void {
  const place = placeOf(wnd);
  Object.assign(wnd, { x, y, width, height });
  invalidateTree(emu, wnd);
  uncover(emu, wnd, place);
  const { bw, captionH } = getNonClientMetrics(wnd.style, false), { cw, ch } = clientSize(wnd);
  sendTo(emu, wnd.hwnd, WM_MOVE, 0, ((y + bw + captionH) & 0xFFFF) << 16 | ((x + bw) & 0xFFFF));
  sendTo(emu, wnd.hwnd, WM_SIZE, how, how === SIZE_MINIMIZED ? 0 : (ch & 0xFFFF) << 16 | (cw & 0xFFFF));
  emu.notifyControlOverlays();
}

/** The user drags a window or its edge; the program hears of it when the drag ends */
export function moveMdiChild(emu: Emulator, wnd: WindowInfo, x: number, y: number, width: number, height: number): void {
  const place = placeOf(wnd);
  Object.assign(wnd, { x, y, width, height });
  invalidateTree(emu, wnd);
  uncover(emu, wnd, place);
  emu.notifyControlOverlays();
}

/** A maximized window covers its MDI client so that only its client area shows */
function fill(emu: Emulator, client: WindowInfo, wnd: WindowInfo): void {
  const { bw, captionH } = getNonClientMetrics(wnd.style, false), { cw, ch } = clientSize(client);
  put(emu, wnd, -bw, -bw - captionH, cw + 2 * bw, ch + 2 * bw + captionH, SIZE_MAXIMIZED);
}

function arrangeIcons(emu: Emulator, client: WindowInfo): void {
  const { cw, ch } = clientSize(client), perRow = Math.max(1, Math.floor(cw / (ICON_WIDTH + ICON_SPACE)));
  childrenOf(emu, client).filter(child => child.minimized).forEach((child, i) => {
    const { bw, captionH } = getNonClientMetrics(child.style, false), height = captionH + 2 * bw;
    put(emu, child, i % perRow * (ICON_WIDTH + ICON_SPACE), ch - height * (Math.floor(i / perRow) + 1), ICON_WIDTH, height, SIZE_MINIMIZED);
  });
}

/** Maximize, minimize or restore a window in an MDI client */
export function changeState(emu: Emulator, client: WindowInfo, wnd: WindowInfo, command: number): void {
  if (!wnd.visible) {
    wnd.visible = true;
    wnd.style = (wnd.style | WS_VISIBLE) >>> 0;
  }
  if (!wnd.maximized && !wnd.minimized) wnd._preMaxRect = { x: wnd.x, y: wnd.y, w: wnd.width, h: wnd.height };
  if (command === SC_MAXIMIZE) {
    if (wnd.maximized) return;
    wnd.minimized = false;
    wnd.maximized = true;
    fill(emu, client, wnd);
  } else if (command === SC_MINIMIZE) {
    if (wnd.minimized) return;
    wnd.maximized = false;
    wnd.minimized = true;
    arrangeIcons(emu, client);
  } else if (command === SC_RESTORE) {
    if (!wnd.maximized && !wnd.minimized) {
      invalidateTree(emu, wnd);
      emu.notifyControlOverlays();
      return;
    }
    const { x, y, w, h } = wnd._preMaxRect!;
    wnd.maximized = wnd.minimized = false;
    put(emu, wnd, x, y, w, h);
  }
  showInFrame(emu, client);
}

export function activateChild(emu: Emulator, client: WindowInfo, hwnd: number): void {
  const before = client.mdiActiveChild ?? 0;
  if (before === hwnd) return;
  const old = get(emu, before), next = get(emu, hwnd);
  client.mdiActiveChild = hwnd;
  if (next) restack(emu, hwnd, 0);
  if (old) {
    sendTo(emu, before, WM_NCACTIVATE, 0, 0);
    sendTo(emu, before, WM_MDIACTIVATE, before, hwnd);
  }
  if (next) {
    // A window that takes the place of a maximized one is maximized, too
    if (old?.maximized && !next.maximized) {
      changeState(emu, client, next, SC_MAXIMIZE);
      changeState(emu, client, old, SC_RESTORE);
    }
    sendTo(emu, hwnd, WM_NCACTIVATE, 1, 0);
    sendTo(emu, hwnd, WM_MDIACTIVATE, before, hwnd);
    if (frameOf(emu, client)?.hwnd === emu.activeWindow) setFocus(emu, hwnd);
  }
  refreshWindowMenu(emu, client);
  emu.notifyControlOverlays();
}

/** The MDI client got another size */
export function mdiClientResized(emu: Emulator, client: WindowInfo): void {
  for (const child of childrenOf(emu, client)) if (child.maximized) fill(emu, client, child);
  arrangeIcons(emu, client);
}

/** Take over the CLIENTCREATESTRUCT a program passes when it creates its MDI client */
export function setUpMdiClient(emu: Emulator, client: WindowInfo, createStruct: number): void {
  const about = emu.memory.readU32(createStruct);
  if (!about) return;
  client.mdiWindowMenu = emu.memory.readU32(about);
  client.mdiFirstId = emu.memory.readU32(about + 4);
}

/** Place of the next window, when the program leaves it to the system */
function defaultPlace(emu: Emulator, client: WindowInfo): { x: number; y: number; width: number; height: number } {
  const { cw, ch } = clientSize(client), { bw, captionH } = getNonClientMetrics(WS_OVERLAPPEDWINDOW, false);
  const step = bw + captionH, steps = Math.floor(ch / (3 * step)), at = step * (childrenOf(emu, client).length % (steps + 1));
  return { x: at, y: at, width: Math.floor(cw * 3 / 4), height: Math.floor(ch * 3 / 4) };
}

/** `about`: MDICREATESTRUCT */
function createChild(emu: Emulator, client: WindowInfo, about: number, wide: boolean): number {
  const { memory } = emu;
  const [classAt, titleAt, instance, x0, y0, cx, cy, asked] = Array.from({ length: 8 }, (_, i) => memory.readU32(about + i * 4));
  const text = (at: number) => (!at ? '' : wide ? memory.readUTF16String(at) : memory.readCString(at));
  const className = classAt < 0x10000 ? emu.atomToClassName.get(classAt) ?? `#${classAt}` : text(classAt);
  const classInfo = emu.windowClasses.get(className) ?? emu.windowClasses.get(className.toUpperCase());
  if (!classInfo) {
    console.warn(`[MDI] class not found: ${className}`);
    return 0;
  }
  const chosen = client.style & MDIS_ALLCHILDSTYLES ? asked : WS_VISIBLE | WS_OVERLAPPEDWINDOW | asked;
  const style = (chosen | WS_CHILD | WS_CLIPSIBLINGS) >>> 0, place = defaultPlace(emu, client), automatic = x0 === CW_USEDEFAULT;
  const wnd: WindowInfo = {
    hwnd: 0, classInfo, wndProc: classInfo.wndProc, parent: client.hwnd,
    x: automatic ? place.x : x0 | 0, y: automatic ? place.y : y0 | 0,
    width: cx === CW_USEDEFAULT || !cx ? place.width : cx, height: cy === CW_USEDEFAULT || !cy ? place.height : cy,
    style, exStyle: 0, mdiChild: true, title: text(titleAt), visible: !!(style & WS_VISIBLE), hMenu: 0,
    extraBytes: new Uint8Array(Math.max(0, classInfo.cbWndExtra)), userData: 0, ownerThreadId: emu.currentThread?.id,
  };
  const hwnd = wnd.hwnd = emu.handles.alloc('window', wnd);
  (client.childList ??= []).unshift(hwnd);
  wnd.controlId = (client.mdiFirstId ?? 0) + client.childList.length - 1;
  console.log(`[MDI] WM_MDICREATE class="${className}" title="${wnd.title}" hwnd=0x${hwnd.toString(16)} size=${wnd.width}x${wnd.height}`);

  const createStruct = prepareCreateStruct(emu, hwnd, wnd, { param: about, instance, menu: wnd.controlId, title: titleAt, className: classAt });
  const refused = !emu.callWndProc(wnd.wndProc, hwnd, WM_NCCREATE, 0, createStruct);
  if (!refused) updateClientArea(emu, wnd);
  if (refused || emu.callWndProc(wnd.wndProc, hwnd, WM_CREATE, 0, createStruct) === -1) {
    destroyWindow(emu, hwnd);
    return 0;
  }
  if (!get(emu, hwnd)) return 0;
  put(emu, wnd, wnd.x, wnd.y, wnd.width, wnd.height);
  if (style & WS_MAXIMIZE) changeState(emu, client, wnd, SC_MAXIMIZE);
  if (style & WS_MINIMIZE) changeState(emu, client, wnd, SC_MINIMIZE);
  else if (wnd.visible) activateChild(emu, client, hwnd);
  refreshWindowMenu(emu, client);
  return hwnd;
}

function next(emu: Emulator, client: WindowInfo, from: number, back: boolean): void {
  const all = (client.childList ?? []).filter(hwnd => get(emu, hwnd)?.visible), at = all.indexOf(from || client.mdiActiveChild || 0);
  if (all.length < 2 || at < 0) return;
  const chosen = all[(at + (back ? all.length - 1 : 1)) % all.length];
  activateChild(emu, client, chosen);
  if (!back) restack(emu, from || all[at], 1); // the one that was in front goes to the back
}

function arrange(emu: Emulator, client: WindowInfo, tile: boolean, horizontal: boolean): void {
  const { cw, ch } = clientSize(client);
  const windows = childrenOf(emu, client).filter(child => child.visible && !child.minimized);
  for (const child of windows) if (child.maximized) changeState(emu, client, child, SC_RESTORE);
  if (!tile) {
    const { bw, captionH } = getNonClientMetrics(WS_CAPTION, false), step = bw + captionH + 1;
    const steps = Math.floor(ch / (3 * step)) + 1;
    windows.forEach((child, i) => put(emu, child, step * (i % steps), step * (i % steps), Math.floor(cw * 3 / 4), Math.floor(ch * 3 / 4)));
    return;
  }
  // As square as possible, with columns of wide windows or rows of tall ones; the last ones have a window more when it does not come out even
  const lines = Math.floor(Math.sqrt(windows.length));
  let at = 0;
  for (let line = 0; line < lines; line++) {
    const count = Math.floor(windows.length / lines) + (line >= lines - windows.length % lines ? 1 : 0);
    for (let i = 0; i < count; i++) {
      const along = (size: number) => [Math.floor(size * i / count), Math.floor(size / count)];
      const across = (size: number) => [Math.floor(size * line / lines), Math.floor(size / lines)];
      const [x, width] = (horizontal ? across : along)(cw), [y, height] = (horizontal ? along : across)(ch);
      put(emu, windows[at++], x, y, width, height);
    }
  }
}

/** Messages to an MDI client; null for those it does not handle by itself */
export function mdiClientMessage(emu: Emulator, client: WindowInfo, message: number, wParam: number, lParam: number, wide: boolean): number | null {
  const child = get(emu, wParam);
  switch (message) {
    case WM_MDICREATE: return lParam ? createChild(emu, client, lParam, wide) : 0;
    case WM_MDIGETACTIVE: {
      const active = client.mdiActiveChild ?? 0;
      if (lParam) emu.memory.writeU32(lParam, get(emu, active)?.maximized ? 1 : 0);
      return active;
    }
    case WM_MDIACTIVATE:
      if (child) activateChild(emu, client, wParam);
      return 0;
    case WM_MDIDESTROY: {
      if (!child) return 0;
      if (client.mdiActiveChild === wParam) {
        const other = client.childList?.find(hwnd => hwnd !== wParam && get(emu, hwnd)?.visible) ?? 0;
        activateChild(emu, client, other);
      }
      destroyWindow(emu, wParam);
      refreshWindowMenu(emu, client);
      emu.notifyControlOverlays();
      return 0;
    }
    case WM_MDIMAXIMIZE: if (child) changeState(emu, client, child, SC_MAXIMIZE); return 0;
    case WM_MDIRESTORE: if (child) changeState(emu, client, child, SC_RESTORE); return 0;
    case WM_MDINEXT: next(emu, client, wParam, !!lParam); return 0;
    case WM_MDICASCADE: arrange(emu, client, false, false); return 1;
    case WM_MDITILE: arrange(emu, client, true, !!(wParam & MDITILE_HORIZONTAL)); return 1;
    case WM_MDIICONARRANGE: arrangeIcons(emu, client); return 0;
    case WM_MDIREFRESHMENU: refreshWindowMenu(emu, client); return frameOf(emu, client)?.hMenu ?? 0;
    case WM_MDISETMENU: { // (menu of the frame, menu in it that lists the windows)
      const frame = frameOf(emu, client), old = frame?.hMenu ?? 0;
      if (lParam && lParam !== client.mdiWindowMenu) {
        const former = getMenu(emu, client.mdiWindowMenu ?? 0);
        if (former) former.items = former.items.filter(item => !client.mdiMenuItems?.includes(item));
        client.mdiMenuItems = undefined;
        client.mdiWindowMenu = lParam;
      }
      if (frame && wParam && wParam !== old) {
        frame.hMenu = wParam;
        if (!old) menuBarChanged(emu, frame);
      }
      refreshWindowMenu(emu, client);
      return old;
    }
    case WM_SIZE: mdiClientResized(emu, client); return 0;
    default: return null;
  }
}

/** The maximized window in the MDI client of a frame window, or 0 */
export function maximizedMdiChild(emu: Emulator, frame: number): number {
  for (const hwnd of get(emu, frame)?.childList ?? []) {
    const client = get(emu, hwnd), active = isMdiClient(client) ? get(emu, client!.mdiActiveChild ?? 0) : null;
    if (active?.maximized) return active.hwnd;
  }
  return 0;
}

/** A click on a window in an MDI child, or on that itself, brings the child to the front */
export function activateMdiChildAt(emu: Emulator, hwnd: number): void {
  for (let wnd = get(emu, hwnd); wnd; wnd = wnd.style & WS_CHILD ? get(emu, wnd.parent) : null) {
    const client = get(emu, wnd.parent);
    if (client && isMdiClient(client)) {
      if (client.mdiActiveChild !== wnd.hwnd) emu.postMessage(wnd.hwnd, WM_CHILDACTIVATE, 0, 0);
      return;
    }
  }
}
