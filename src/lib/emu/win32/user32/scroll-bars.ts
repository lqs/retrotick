import type { Emulator } from '../../emulator';
import { WM_HSCROLL, WM_VSCROLL, WS_DISABLED, WS_HSCROLL, WS_VSCROLL } from '../types';
import { LVS_OWNERDRAWFIXED, LVS_REPORT, LVS_TYPEMASK } from '../list-view-constants';
import type { WindowInfo } from './types';

export const SB_HORZ = 0, SB_VERT = 1, SB_CTL = 2, SB_BOTH = 3;
export const SB_THUMBPOSITION = 4, SB_THUMBTRACK = 5, SB_ENDSCROLL = 8;
const SBS_VERT = 1;

/** Width of a vertical and height of a horizontal scroll bar */
export const SCROLL_BAR_SIZE = 16;
/** The square between the two scroll bars of a window */
export const SCROLL_CORNER_CLASS = 'SCROLLCORNER';

/** These draw their scroll bars themselves, inside the window */
const WITH_OWN_BARS = ['EDIT', 'LISTBOX', 'COMBOBOX', 'RICHEDIT', 'RICHEDIT20A', 'RICHEDIT20W', 'SYSLISTVIEW32', 'SYSTREEVIEW32', 'MDICLIENT'];

export interface ScrollBarState { min: number; max: number; page: number; pos: number; track?: number; disabled?: boolean }

/** What the UI needs to show a scroll bar */
export interface ScrollBarView extends ScrollBarState { bar: number; vertical: boolean }

export function scrollBar(wnd: WindowInfo, bar: number): ScrollBarState {
  const bars = wnd.scrollInfo ??= [];
  return bars[bar] ??= { min: 0, max: bar === SB_CTL ? 0 : 100, page: 0, pos: 0 };
}

const styleOf = (bar: number): number => bar === SB_BOTH ? WS_HSCROLL | WS_VSCROLL : bar === SB_VERT ? WS_VSCROLL : WS_HSCROLL;

/** Whether the program draws the rows of a list view by itself, so that the list is painted like any window */
export const isPaintedListView = ({ style, classInfo }: Pick<WindowInfo, 'style' | 'classInfo'>): boolean =>
  (style & LVS_TYPEMASK) === LVS_REPORT && !!(style & LVS_OWNERDRAWFIXED) && /^syslistview32$/i.test(classInfo.baseClassName ?? classInfo.className);

/** The standard bars that a window has at its right and lower edges */
export function windowBars({ style, classInfo, win16 }: WindowInfo): { vertical: boolean; horizontal: boolean } {
  if (win16) return { vertical: false, horizontal: false }; // not shown yet
  const own = !isPaintedListView({ style, classInfo }) && WITH_OWN_BARS.includes((classInfo.baseClassName ?? classInfo.className).toUpperCase());
  return { vertical: !own && !!(style & WS_VSCROLL), horizontal: !own && !!(style & WS_HSCROLL) };
}

/** Show or hide standard bars; true if that changed anything */
export function showBars(wnd: WindowInfo, bar: number, show: boolean): boolean {
  const before = wnd.style, bits = styleOf(bar);
  wnd.style = (show ? before | bits : before & ~bits) >>> 0;
  return wnd.style !== before;
}

export function scrollBarView(wnd: WindowInfo, bar: number): ScrollBarView {
  const state = scrollBar(wnd, bar);
  return {
    ...state, bar, vertical: bar === SB_CTL ? !!(wnd.style & SBS_VERT) : bar === SB_VERT,
    disabled: !!state.disabled || (bar === SB_CTL && !!(wnd.style & WS_DISABLED)) || state.max - state.min < Math.max(1, state.page),
  };
}

/** Highest position the thumb can take */
export const lastPosition = ({ min, max, page }: ScrollBarState): number => Math.max(min, max - Math.max(0, page - 1));

/** The user moved a scroll bar: tell the window, or the parent of a control */
export function scrollByUser(emu: Emulator, hwnd: number, bar: number, code: number, position = 0): void {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd) return;
  const view = scrollBarView(wnd, bar), thumb = code === SB_THUMBTRACK || code === SB_THUMBPOSITION;
  if (thumb) scrollBar(wnd, bar).track = position;
  emu.postMessage(bar === SB_CTL ? wnd.parent : hwnd, view.vertical ? WM_VSCROLL : WM_HSCROLL,
    (code | (thumb ? position & 0xFFFF : 0) << 16) >>> 0, bar === SB_CTL ? hwnd : 0);
}
