import type { Emulator } from '../../emulator';

import type { WinMsg } from '../../emulator';
import { SCROLL_BAR_SIZE, windowBars } from './scroll-bars';
import type { WindowInfo } from './types';
import { WS_CAPTION, WS_DLGFRAME, WS_BORDER, WS_THICKFRAME, WS_CHILD, WS_MAXIMIZE, WS_MINIMIZE, WS_POPUP, WS_VISIBLE, WS_EX_CLIENTEDGE, WS_EX_STATICEDGE, WM_GETMINMAXINFO } from '../types';

// Helper: write a WinMsg into a MSG struct at pMsg, filling pt from lParam for mouse messages
export function writeMsgStruct(emu: Emulator, pMsg: number, msg: WinMsg): void {
  emu.memory.writeU32(pMsg, msg.hwnd);
  emu.memory.writeU32(pMsg + 4, msg.message);
  emu.memory.writeU32(pMsg + 8, msg.wParam);
  emu.memory.writeU32(pMsg + 12, msg.lParam);
  emu.memory.writeU32(pMsg + 16, (Date.now() & 0xFFFFFFFF) >>> 0); // time
  // pt: for mouse messages (0x200..0x20d), convert client coords from lParam to screen coords
  if (msg.message >= 0x200 && msg.message <= 0x20d) {
    const clientX = (msg.lParam & 0xFFFF) << 16 >> 16;   // sign-extend
    const clientY = (msg.lParam >>> 16) << 16 >> 16;
    const origin = clientOrigin(emu, msg.hwnd ? emu.handles.get<WindowInfo>(msg.hwnd) : null);
    emu.memory.writeU32(pMsg + 20, ((origin.x + clientX) | 0) >>> 0);  // pt.x (screen)
    emu.memory.writeU32(pMsg + 24, ((origin.y + clientY) | 0) >>> 0);  // pt.y (screen)
  } else {
    emu.memory.writeU32(pMsg + 20, 0);
    emu.memory.writeU32(pMsg + 24, 0);
  }
}

// Compute client area from total window dimensions
export function getNonClientMetrics(style: number, hasMenu: boolean, win16 = false, shaped = false) {
  // A shaped (SetWindowRgn) window paints its own frame; it has no standard
  // non-client area — the whole window is client.
  if (shaped) return { bw: 0, captionH: 0, menuH: 0 };
  let bw = 0, captionH = 0, menuH = 0;
  if (win16) {
    // Windows 3.1: thinner chrome — 1px border, 20px caption, 20px menu
    if (style & (WS_THICKFRAME | WS_DLGFRAME | WS_BORDER)) bw = 1;
    if ((style & WS_CAPTION) === WS_CAPTION) captionH = 20;
    if (hasMenu) menuH = 20;
  } else {
    // Win32: standard metrics
    if (style & WS_THICKFRAME) bw = 4;        // SM_CXSIZEFRAME
    else if (style & WS_DLGFRAME) bw = 3;     // SM_CXFIXEDFRAME
    else if (style & WS_BORDER) bw = 1;       // SM_CXBORDER
    if ((style & WS_CAPTION) === WS_CAPTION) captionH = 19; // SM_CYCAPTION
    if (hasMenu) menuH = 19; // SM_CYMENU
  }
  return { bw, captionH, menuH };
}

const SIZEOF_MINMAXINFO = 40, MIN_TRACK_SIZE = 24;

/** Smallest size of a window with a caption (SM_CXMINTRACK, SM_CYMINTRACK) */
const MIN_TRACK = [112, 27];

/** Ask a window by WM_GETMINMAXINFO how large it may be, and keep a size within that */
export function clampToMinTrackSize(emu: Emulator, hwnd: number, wnd: WindowInfo, w: number, h: number): { w: number; h: number } {
  if (!(wnd.style & WS_THICKFRAME) && wnd.style & (WS_POPUP | WS_CHILD)) return { w, h };
  const { bw } = getNonClientMetrics(wnd.style, false, wnd.win16), screen = [emu.screenWidth + 2 * bw, emu.screenHeight + 2 * bw];
  const least = wnd.style & (WS_DLGFRAME | WS_BORDER) ? MIN_TRACK : [2 * bw, 2 * bw], answer = [...least, ...screen];
  if (wnd.wndProc) {
    // MINMAXINFO: a reserved point, then the maximized size and position, the smallest and the largest size
    const at = emu.allocHeap(SIZEOF_MINMAXINFO), before = [0, 0, ...screen, -bw, -bw, ...answer];
    before.forEach((value, i) => emu.memory.writeU32(at + i * 4, value >>> 0));
    emu.callWndProc(wnd.wndProc, hwnd, WM_GETMINMAXINFO, 0, at);
    answer.forEach((_, i) => { answer[i] = emu.memory.readI32(at + MIN_TRACK_SIZE + i * 4); });
  }
  const [minW, minH, maxW, maxH] = answer;
  [wnd.minTrackWidth, wnd.minTrackHeight] = [minW, minH].map(size => Math.max(0, size));
  // A window larger than the page can be scrolled, so that only a limit set by the program counts
  const clamp = (size: number, min: number, max: number, usual: number) => Math.max(max === usual ? size : Math.min(size, max), min);
  return { w: clamp(w, minW, maxW, screen[0]), h: clamp(h, minH, maxH, screen[1]) };
}

export function getClientSize(style: number, hasMenu: boolean, totalW: number, totalH: number, win16 = false, shaped = false) {
  const { bw, captionH, menuH } = getNonClientMetrics(style, hasMenu, win16, shaped);
  return {
    cw: Math.max(1, totalW - 2 * bw),
    ch: Math.max(1, totalH - 2 * bw - captionH - menuH),
  };
}

/** Select a combo box item (-1 or undefined = none); the edit or static part shows its text */
export function selectComboItem(wnd: WindowInfo, index: number | undefined): void {
  wnd.cbSelectedIndex = index;
  wnd.title = wnd.cbItems?.[index ?? -1] ?? '';
}

/** The style of a window with the bits that tell its state */
export function currentStyle({ style, visible, minimized, maximized }: WindowInfo): number {
  return ((style & ~(WS_VISIBLE | WS_MINIMIZE | WS_MAXIMIZE)) | (visible ? WS_VISIBLE : 0) | (minimized ? WS_MINIMIZE : 0) | (maximized ? WS_MAXIMIZE : 0)) >>> 0;
}

/** The name of a window's class, as the program knows it */
export const classNameOf = ({ classInfo }: WindowInfo): string => classInfo.givenName ?? classInfo.className ?? '';

export interface Inset { x: number; y: number; right: number; bottom: number }

/** Classes of controls that the page shows, with their edges */
const PAGE_CLASSES = new Set(['BUTTON', 'EDIT', 'STATIC', 'LISTBOX', 'COMBOBOX', 'SCROLLBAR', 'MSCTLS_TRACKBAR32', 'MSCTLS_PROGRESS32', 'SYSANIMATE32', 'MSCTLS_HOTKEY32',
  'RICHEDIT20W', 'RICHEDIT20A', 'RICHEDIT', 'SYSTABCONTROL32', 'SYSTREEVIEW32', 'SYSLISTVIEW32', 'MSCTLS_STATUSBAR32', 'MSCTLS_STATUSBAR', 'TOOLBARWINDOW32', 'MDICLIENT', '#32770']);

/** Whether the edges of a window are painted on the canvas: those of child windows with a class of the program */
export function hasPaintedFrame({ style, win16, classInfo, mdiChild }: WindowInfo): boolean {
  return !!(style & WS_CHILD) && !win16 && !mdiChild && !PAGE_CLASSES.has((classInfo.baseClassName ?? classInfo.className).toUpperCase());
}

/** Child windows whose whole area belongs to the page or to code here */
export const isPageControl = (wnd: WindowInfo): boolean => !hasPaintedFrame(wnd) && !wnd.inset;

export const CLIENT_EDGE = 2, STATIC_EDGE = 1;
const edgesOf = (wnd: WindowInfo): number =>
  (hasPaintedFrame(wnd) ? (wnd.exStyle & WS_EX_CLIENTEDGE ? CLIENT_EDGE : 0) + (wnd.exStyle & WS_EX_STATICEDGE ? STATIC_EDGE : 0) : 0);

/** Space between the edges of a window and its client area, which the program may have changed */
export const clientInset = (wnd: WindowInfo): Inset => wnd.inset ?? standardInset(wnd);

export function standardInset(wnd: WindowInfo): Inset {
  // Of a child window hMenu is its number
  const { bw, captionH, menuH } = getNonClientMetrics(wnd.style, !(wnd.style & WS_CHILD) && wnd.hMenu !== 0, wnd.win16, wnd.shaped);
  const bars = windowBars(wnd), edge = bw + edgesOf(wnd);
  return {
    x: edge, y: edge + captionH + menuH,
    right: edge + (bars.vertical ? SCROLL_BAR_SIZE : 0), bottom: edge + (bars.horizontal ? SCROLL_BAR_SIZE : 0),
  };
}

/** Height of a combo box while its list is closed */
export const COMBO_BOX_HEIGHT = 21;
const CBS_TYPE = 3, CBS_DROPDOWN = 2;

/** Height on the screen: that of a combo box includes the list only while it always shows */
export function shownHeight({ classInfo, style, height }: WindowInfo): number {
  const isDropDown = (classInfo?.baseClassName ?? classInfo?.className ?? '').toUpperCase() === 'COMBOBOX' && (style & CBS_TYPE) >= CBS_DROPDOWN;
  return isDropDown ? Math.min(height, COMBO_BOX_HEIGHT) : height;
}

export function clientSize(wnd: WindowInfo): { cw: number; ch: number } {
  const inset = clientInset(wnd);
  return { cw: Math.max(1, wnd.width - inset.x - inset.right), ch: Math.max(1, shownHeight(wnd) - inset.y - inset.bottom) };
}

/** Position of a window's client area on the screen */
export function clientOrigin(emu: Emulator, wnd: WindowInfo | null | undefined): { x: number; y: number } {
  if (!wnd) return { x: 0, y: 0 }; // desktop
  const parent = clientOrigin(emu, wnd.style & WS_CHILD && wnd.parent ? emu.handles.get<WindowInfo>(wnd.parent) : null);
  const inset = clientInset(wnd);
  return { x: parent.x + wnd.x + inset.x, y: parent.y + wnd.y + inset.y };
}

const BS_TYPEMASK = 0x0F, BS_GROUPBOX = 7, SS_NOTIFY = 0x100;

/** Group boxes and labels let the mouse through to what is behind them */
export function isTransparentToMouse({ classInfo, style }: WindowInfo): boolean {
  const name = (classInfo.baseClassName ?? classInfo.className).toUpperCase();
  return name === 'STATIC' ? !(style & SS_NOTIFY) : name === 'BUTTON' && (style & BS_TYPEMASK) === BS_GROUPBOX;
}

/** Whether a window has the screen for itself: in DirectDraw's exclusive mode, or without a frame over all of a display mode the program has set */
export function takesScreen(emu: Emulator, wnd: WindowInfo): boolean {
  if (wnd.fullscreen) return true;
  return emu.displayModeSet && wnd.visible && (wnd.style & WS_CAPTION) !== WS_CAPTION && wnd.width >= emu.screenWidth && wnd.height >= emu.screenHeight;
}
