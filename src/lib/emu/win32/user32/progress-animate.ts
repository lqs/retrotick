import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import { findResourceForModule } from '../kernel32/resource';
import { ACS_AUTOPLAY, WM_USER } from '../types';

const PBM_SETRANGE = WM_USER + 1, PBM_SETPOS = WM_USER + 2, PBM_DELTAPOS = WM_USER + 3, PBM_SETSTEP = WM_USER + 4;
const PBM_STEPIT = WM_USER + 5, PBM_SETRANGE32 = WM_USER + 6, PBM_GETRANGE = WM_USER + 7, PBM_GETPOS = WM_USER + 8;
const DEFAULT_STEP = 10;

const ACM_OPENA = WM_USER + 100, ACM_PLAY = WM_USER + 101, ACM_STOP = WM_USER + 102, ACM_OPENW = WM_USER + 103;
const ACN_START = 1, ACN_STOP = 2, WM_COMMAND = 0x0111;
const REPEAT_FOREVER = 0xFFFFFFFF, LAST_FRAME = 0xFFFF;

/** Messages of a progress bar; undefined for those it does not know */
export function progressMessage(emu: Emulator, wnd: WindowInfo, message: number, wParam: number, lParam: number): number | undefined {
  const min = wnd.trackMin ?? 0, max = wnd.trackMax ?? 100, pos = wnd.trackPos ?? min;
  const move = (to: number) => {
    wnd.trackPos = Math.max(min, Math.min(max, to));
    if (wnd.trackPos !== pos) emu.notifyControlOverlays();
    return pos;
  };
  const setRange = (low: number, high: number) => {
    wnd.trackMin = low;
    wnd.trackMax = high;
    wnd.trackPos = Math.max(low, Math.min(high, pos));
    emu.notifyControlOverlays();
    return ((max << 16) | (min & 0xFFFF)) >>> 0;
  };
  switch (message) {
    case PBM_SETRANGE: return setRange(lParam & 0xFFFF, lParam >>> 16);
    case PBM_SETRANGE32: return setRange(wParam | 0, lParam | 0);
    case PBM_GETRANGE:
      if (lParam) { emu.memory.writeU32(lParam, min >>> 0); emu.memory.writeU32(lParam + 4, max >>> 0); }
      return wParam ? min : max;
    case PBM_SETPOS: return move(wParam | 0);
    case PBM_DELTAPOS: return move(pos + (wParam | 0));
    case PBM_SETSTEP: { const old = wnd.progressStep ?? DEFAULT_STEP; wnd.progressStep = wParam | 0; return old; }
    case PBM_STEPIT: { const next = pos + (wnd.progressStep ?? DEFAULT_STEP); return move(next > max ? min + (next - max) : next); }
    case PBM_GETPOS: return pos;
    default: return undefined;
  }
}

/** Messages of an animation control; undefined for those it does not know */
export function animateMessage(emu: Emulator, wnd: WindowInfo, message: number, wParam: number, lParam: number): number | undefined {
  const tell = (code: number) => {
    if (wnd.parent) emu.postMessage(wnd.parent, WM_COMMAND, (code << 16) | ((wnd.controlId ?? 0) & 0xFFFF), wnd.hwnd);
  };
  const play = (first: number, last: number, repeat: number) => {
    if (!wnd.animation) return 0;
    wnd.animation = { ...wnd.animation, playing: true, first, last, repeat };
    emu.notifyControlOverlays();
    tell(ACN_START);
    return 1;
  };
  const open = (data: Uint8Array) => {
    wnd.animation = { data, playing: false, first: 0, last: LAST_FRAME, repeat: REPEAT_FOREVER };
    if (wnd.style & ACS_AUTOPLAY) play(0, LAST_FRAME, REPEAT_FOREVER);
    emu.notifyControlOverlays();
    return 1;
  };
  switch (message) {
    case ACM_OPENA: case ACM_OPENW: {
      wnd.animation = undefined;
      emu.notifyControlOverlays();
      if (!lParam) return 1;
      const name = lParam < 0x10000 ? lParam : message === ACM_OPENW ? emu.memory.readUTF16String(lParam) : emu.memory.readCString(lParam);
      const parent = emu.handles.get<WindowInfo>(wnd.parent);
      const entry = findResourceForModule(emu, wParam || parent?.classInfo.hInstance || emu.pe.imageBase, 'AVI', name);
      if (entry) return open(emu.memory.slice(entry.imageBase + entry.dataRva, entry.dataSize).slice());
      if (typeof name === 'number') return 0;
      const path = emu.resolvePath(name), file = emu.fs.findFile(path, emu.additionalFiles);
      if (!file) return 0;
      emu.fs.fetchFileData(file, emu.additionalFiles, path).then(data => { if (data && emu.handles.get(wnd.hwnd) === wnd) open(new Uint8Array(data)); });
      return 1;
    }
    case ACM_PLAY: return play(lParam & 0xFFFF, lParam >>> 16, wParam);
    case ACM_STOP:
      if (!wnd.animation) return 0;
      wnd.animation = { ...wnd.animation, playing: false };
      emu.notifyControlOverlays();
      tell(ACN_STOP);
      return 1;
    default: return undefined;
  }
}
