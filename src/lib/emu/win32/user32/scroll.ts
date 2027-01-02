import { invalidate } from '../../update-area';
import { updateClientArea } from './window-position';
import type { Emulator } from '../../emulator';
import { WM_SIZE } from '../types';
import { clientSize } from './_helpers';
import { SB_BOTH, SB_CTL, SB_HORZ, lastPosition, scrollBar, showBars } from './scroll-bars';
import type { WindowInfo } from './types';

const SIF_RANGE = 0x01, SIF_PAGE = 0x02, SIF_POS = 0x04, SIF_DISABLENOSCROLL = 0x08, SIF_TRACKPOS = 0x10;
const ESB_DISABLE_BOTH = 3;
// SCROLLINFO
const SI_MASK = 4, SI_MIN = 8, SI_MAX = 12, SI_PAGE = 16, SI_POS = 20, SI_TRACKPOS = 24;
const SBM_SETPOS = 0xE0, SBM_GETPOS = 0xE1, SBM_SETRANGE = 0xE2, SBM_GETRANGE = 0xE3, SBM_ENABLE_ARROWS = 0xE4, SBM_SETRANGEREDRAW = 0xE6, SBM_SETSCROLLINFO = 0xE9, SBM_GETSCROLLINFO = 0xEA;

type Outcome = number | undefined;

function setPosition(emu: Emulator, wnd: WindowInfo, bar: number, position: number): number {
  const state = scrollBar(wnd, bar), before = state.pos;
  state.pos = Math.min(Math.max(position, state.min), lastPosition(state));
  if (state.pos !== before) emu.notifyControlOverlays();
  return before;
}

/** Standard bars exist only while there is something to scroll */
function adjust(emu: Emulator, wnd: WindowInfo, bar: number, keep: boolean, result: number): Outcome {
  const state = scrollBar(wnd, bar);
  state.pos = Math.min(Math.max(state.pos, state.min), lastPosition(state));
  const needed = state.max - state.min >= Math.max(1, state.page);
  if (bar === SB_CTL || (keep && !needed)) { state.disabled = !needed && keep; emu.notifyControlOverlays(); return result; }
  state.disabled = false;
  return show(emu, wnd, bar, needed, result);
}

function show(emu: Emulator, wnd: WindowInfo, bar: number, visible: boolean, result: number): Outcome {
  const changed = showBars(wnd, bar, visible);
  emu.notifyControlOverlays();
  if (!changed) return result;
  updateClientArea(emu, wnd);
  invalidate(wnd, null, true);
  if (!wnd.wndProc) return result;
  const { cw, ch } = clientSize(wnd);
  return emu.tailCallWndProc(wnd.wndProc, wnd.hwnd, WM_SIZE, 0, (ch & 0xFFFF) << 16 | (cw & 0xFFFF), () => result);
}

function setInfo(emu: Emulator, wnd: WindowInfo, bar: number, at: number): Outcome {
  const { memory } = emu, mask = memory.readU32(at + SI_MASK), state = scrollBar(wnd, bar);
  if (mask & SIF_RANGE) { state.min = memory.readI32(at + SI_MIN); state.max = Math.max(state.min, memory.readI32(at + SI_MAX)); }
  if (mask & SIF_PAGE) state.page = memory.readU32(at + SI_PAGE);
  if (mask & SIF_POS) state.pos = memory.readI32(at + SI_POS);
  state.pos = Math.min(Math.max(state.pos, state.min), lastPosition(state));
  if (mask & (SIF_RANGE | SIF_PAGE)) return adjust(emu, wnd, bar, !!(mask & SIF_DISABLENOSCROLL), state.pos);
  emu.notifyControlOverlays();
  return state.pos;
}

function getInfo(emu: Emulator, wnd: WindowInfo, bar: number, at: number): number {
  const { memory } = emu, mask = memory.readU32(at + SI_MASK), state = scrollBar(wnd, bar);
  if (mask & SIF_RANGE) { memory.writeU32(at + SI_MIN, state.min >>> 0); memory.writeU32(at + SI_MAX, state.max >>> 0); }
  if (mask & SIF_PAGE) memory.writeU32(at + SI_PAGE, state.page);
  if (mask & SIF_POS) memory.writeU32(at + SI_POS, state.pos >>> 0);
  if (mask & SIF_TRACKPOS) memory.writeU32(at + SI_TRACKPOS, (state.track ?? state.pos) >>> 0);
  return 1;
}

function getRange(emu: Emulator, wnd: WindowInfo, bar: number, min: number, max: number): number {
  const state = scrollBar(wnd, bar);
  if (min) emu.memory.writeU32(min, state.min >>> 0);
  if (max) emu.memory.writeU32(max, state.max >>> 0);
  return 1;
}

function setRange(emu: Emulator, wnd: WindowInfo, bar: number, min: number, max: number): Outcome {
  Object.assign(scrollBar(wnd, bar), { min, max: Math.max(min, max) });
  return adjust(emu, wnd, bar, false, 1);
}

/** Messages of the SCROLLBAR class; null for all others */
export function scrollBarMessage(emu: Emulator, wnd: WindowInfo, message: number, wParam: number, lParam: number): Outcome | null {
  switch (message) {
    case SBM_SETPOS: return setPosition(emu, wnd, SB_CTL, wParam | 0);
    case SBM_GETPOS: return scrollBar(wnd, SB_CTL).pos;
    case SBM_SETRANGE: case SBM_SETRANGEREDRAW: return setRange(emu, wnd, SB_CTL, wParam | 0, lParam | 0);
    case SBM_GETRANGE: return getRange(emu, wnd, SB_CTL, wParam, lParam);
    case SBM_ENABLE_ARROWS: scrollBar(wnd, SB_CTL).disabled = (wParam & ESB_DISABLE_BOTH) === ESB_DISABLE_BOTH; emu.notifyControlOverlays(); return 1;
    case SBM_SETSCROLLINFO: return setInfo(emu, wnd, SB_CTL, lParam);
    case SBM_GETSCROLLINFO: return getInfo(emu, wnd, SB_CTL, lParam);
    default: return null;
  }
}

export function registerScroll(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');
  /** All take (window, bar, …) and fail for an unknown window */
  const register = (name: string, args: number, act: (wnd: WindowInfo, bar: number) => Outcome) => user32.register(name, args, () => {
    const wnd = emu.handles.get<WindowInfo>(emu.readArg(0));
    return wnd ? act(wnd, emu.readArg(1)) : 0;
  });

  register('SetScrollPos', 4, (wnd, bar) => setPosition(emu, wnd, bar, emu.readArg(2) | 0));
  register('GetScrollPos', 2, (wnd, bar) => scrollBar(wnd, bar).pos);
  register('SetScrollInfo', 4, (wnd, bar) => setInfo(emu, wnd, bar, emu.readArg(2)));
  register('GetScrollInfo', 3, (wnd, bar) => getInfo(emu, wnd, bar, emu.readArg(2)));
  register('SetScrollRange', 5, (wnd, bar) => setRange(emu, wnd, bar, emu.readArg(2) | 0, emu.readArg(3) | 0));
  register('GetScrollRange', 4, (wnd, bar) => getRange(emu, wnd, bar, emu.readArg(2), emu.readArg(3)));
  register('ShowScrollBar', 3, (wnd, bar) => {
    if (bar !== SB_CTL) return show(emu, wnd, bar, !!emu.readArg(2), 1);
    wnd.visible = !!emu.readArg(2);
    emu.notifyControlOverlays();
    return 1;
  });
  register('EnableScrollBar', 3, (wnd, bar) => {
    const disabled = (emu.readArg(2) & ESB_DISABLE_BOTH) === ESB_DISABLE_BOTH;
    for (const each of bar === SB_BOTH ? [SB_HORZ, SB_HORZ + 1] : [bar]) scrollBar(wnd, each).disabled = disabled;
    emu.notifyControlOverlays();
    return 1;
  });
}
