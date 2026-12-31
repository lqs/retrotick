import type { Emulator, Win16Module } from '../../emulator';
import type { WindowInfo, WndClassInfo } from '../../win32/user32/types';
import type { Win16UserHelpers } from './index';
import { classProc, programWndProc } from './system-classes';
import { GWL_EXSTYLE, GWL_STYLE } from '../../win32/types';

// Win16 USER module — the words and longs of windows and classes

const GWL_WNDPROC = -4, GWW_HINSTANCE = -6, GWW_HWNDPARENT = -8, GWW_ID = -12;
const GCL_MENUNAME = -8, GCW_HBRBACKGROUND = -10, GCW_HCURSOR = -12, GCW_HICON = -14, GCW_HMODULE = -16,
  GCW_CBWNDEXTRA = -18, GCW_CBCLSEXTRA = -20, GCL_WNDPROC = -24, GCW_STYLE = -26, GCW_ATOM = -32;
const SIZEOF_WORD = 2, SIZEOF_LONG = 4;

const signed = (index: number) => (index << 16) >> 16;

/** A number among the extra bytes of a window or class. A long that has only room for a word is one. */
function extra(bytes: Uint8Array | undefined, index: number, size: number, value?: number): number {
  const length = bytes && index + size > bytes.length ? SIZEOF_WORD : size;
  if (!bytes || index + length > bytes.length) return 0;
  let old = 0;
  for (let i = 0; i < length; i++) {
    old |= bytes[index + i] << (i * 8);
    if (value !== undefined) bytes[index + i] = value >>> (i * 8);
  }
  return old;
}

export function registerWin16UserWindowWords(emu: Emulator, user: Win16Module, h: Win16UserHelpers): void {
  const window = (hWnd: number) => emu.handles.get<WindowInfo>(hWnd);

  function windowField(wnd: WindowInfo, index: number, value?: number): number {
    const set = value !== undefined;
    switch (index) {
      case GWL_WNDPROC: {
        const old = wnd.rawWndProc || wnd.wndProc || classProc({ ...wnd.classInfo, rawWndProc: 0, wndProc: 0 });
        if (set) {
          wnd.rawWndProc = programWndProc(value);
          wnd.wndProc = h.resolveFarPtr(wnd.rawWndProc);
        }
        return old;
      }
      case GWW_HINSTANCE: return wnd.hInstance || emu.ne?.dataSegSelector || 0;
      case GWW_HWNDPARENT: return wnd.parent || 0;
      case GWW_ID: {
        const old = wnd.controlId ?? 0;
        if (set) wnd.controlId = value;
        return old;
      }
      case GWL_STYLE: {
        const old = wnd.style || 0;
        if (set) wnd.style = value;
        return old;
      }
      case GWL_EXSTYLE: {
        const old = wnd.exStyle || 0;
        if (set) wnd.exStyle = value;
        return old;
      }
      default: return 0;
    }
  }

  /** The fields of a class; a program may replace them */
  function classField(cls: WndClassInfo, index: number, value?: number): number {
    const swap = (field: 'hbrBackground' | 'hCursor' | 'hIcon' | 'menuName' | 'cbWndExtra' | 'cbClsExtra' | 'style'): number => {
      const old = cls[field] || 0;
      if (value !== undefined) cls[field] = value;
      return old;
    };
    switch (index) {
      case GCL_MENUNAME: return swap('menuName');
      case GCW_HBRBACKGROUND: return swap('hbrBackground');
      case GCW_HCURSOR: return swap('hCursor');
      case GCW_HICON: return swap('hIcon');
      case GCW_CBWNDEXTRA: return swap('cbWndExtra');
      case GCW_CBCLSEXTRA: return swap('cbClsExtra');
      case GCW_STYLE: return swap('style');
      case GCW_HMODULE: return cls.hInstance || emu.ne?.dataSegSelector || 0;
      case GCW_ATOM:
        for (const [atom, name] of emu.atomToClassName) if (name.toUpperCase() === cls.className.toUpperCase()) return atom;
        return 0;
      case GCL_WNDPROC: {
        const old = classProc(cls);
        if (value !== undefined) {
          cls.rawWndProc = programWndProc(value);
          cls.wndProc = h.resolveFarPtr(cls.rawWndProc);
        }
        return old;
      }
      default: return 0;
    }
  }

  function windowData(hWnd: number, index: number, size: number, value?: number): number {
    const wnd = window(hWnd);
    if (!wnd) return 0;
    return signed(index) < 0 ? windowField(wnd, signed(index), value) : extra(wnd.extraBytes, index, size, value);
  }

  function classData(hWnd: number, index: number, size: number, value?: number): number {
    const cls = window(hWnd)?.classInfo;
    if (!cls) return 0;
    if (signed(index) < 0) return classField(cls, signed(index), value);
    cls.extraBytes ??= new Uint8Array(cls.cbClsExtra || 0);
    return extra(cls.extraBytes, index, size, value);
  }

  // Get…(hWnd, nIndex) — 4 bytes; Set…Word(hWnd, nIndex, word) — 6 bytes; Set…Long(hWnd, nIndex, long) — 8 bytes
  const register = (what: string, data: typeof windowData, getWord: number, setWord: number, getLong: number, setLong: number) => {
    const get = (size: number) => () => {
      const [hWnd, index] = emu.readPascalArgs16([2, 2]);
      return data(hWnd, index, size);
    };
    const set = (size: number) => () => {
      const [hWnd, index, value] = emu.readPascalArgs16([2, 2, size]);
      return data(hWnd, index, size, value);
    };
    user.register(`Get${what}Word`, 4, get(SIZEOF_WORD), getWord);
    user.register(`Set${what}Word`, 6, set(SIZEOF_WORD), setWord);
    user.register(`Get${what}Long`, 4, get(SIZEOF_LONG), getLong);
    user.register(`Set${what}Long`, 8, set(SIZEOF_LONG), setLong);
  };
  register('Class', classData, 129, 130, 131, 132);
  register('Window', windowData, 133, 134, 135, 136);
}
