import type { Emulator } from '../../emulator';
import type { WindowInfo, WndClassInfo } from '../../win32/user32/types';
import { getClientSize } from '../../win32/user32/_helpers';
import { WM_GETTEXT, WM_GETTEXTLENGTH, WM_SETTEXT } from '../../win32/types';
import { ansiLength } from '../../memory';
import { SYSTEM_CLASS_PROC_16 } from '../../ne-selectors';
import { handleComboBoxMessage16, handleListBoxMessage16 } from './list-messages';
import { handleEditMessage16 } from './edit-messages';
import { handleMdiClientMessage16 } from './mdi-messages';

// Win16 USER module — the window classes of Windows itself, whose behaviour is implemented here.
//
// To programs each has a procedure of its own. A program can register a class of its own that
// passes its messages on to one of them; `baseClassName` tells which one that is.

const SYSTEM_CLASSES = ['BUTTON', 'EDIT', 'STATIC', 'LISTBOX', 'SCROLLBAR', 'COMBOBOX', 'MDICLIENT'];
const COLOR_APPWORKSPACE_BRUSH = 13;
const SIZEOF_ENTRY = 4;

const BM_GETCHECK = 0x0400, BM_SETCHECK = 0x0401, BM_GETSTATE = 0x0402, BM_SETSTATE = 0x0403, BM_SETSTYLE = 0x0404;
const STM_SETICON = 0x0400, STM_GETICON = 0x0401, SS_TYPEMASK = 0x1F, SS_ICON = 0x03, ICON_SIZE = 32;
const BS_TYPEMASK = 0x0F, BM_CHECK_MASK = 0x03;

/** Entry points of the procedures of the system classes */
export const systemClassEntries = SYSTEM_CLASSES.map((_, i) => SYSTEM_CLASS_PROC_16 + i * SIZEOF_ENTRY);

/** The system class a far pointer is the procedure of */
export const systemClassOfProc = (raw: number): string | undefined => SYSTEM_CLASSES[systemClassEntries.indexOf(raw)];

/** 0 when `raw` is the procedure of a system class, i.e. no program code is involved */
export const programWndProc = (raw: number): number => systemClassOfProc(raw) ? 0 : raw;

/** The class that decides how a window behaves, in capitals */
export const effectiveClass = ({ classInfo }: WindowInfo): string => (classInfo?.baseClassName ?? classInfo?.className ?? '').toUpperCase();

/** What programs get as the procedure of a class */
export function classProc({ rawWndProc, wndProc, baseClassName, className }: WndClassInfo): number {
  const system = SYSTEM_CLASSES.indexOf((baseClassName ?? className).toUpperCase());
  return rawWndProc || wndProc || systemClassEntries[Math.max(0, system)];
}

export function systemClass(name: string): WndClassInfo | undefined {
  if (!SYSTEM_CLASSES.includes(name)) return undefined;
  return {
    className: name, wndProc: 0, style: 0, cbClsExtra: 0, cbWndExtra: 0, hInstance: 0, hIcon: 0, hCursor: 0, menuName: 0,
    hbrBackground: name === 'MDICLIENT' ? COLOR_APPWORKSPACE_BRUSH : 0,
  };
}

function handleButtonMessage16(emu: Emulator, wnd: WindowInfo, message: number, wParam: number): number | undefined {
  switch (message) {
    case BM_GETCHECK: case BM_GETSTATE: return (wnd.checked ?? 0) & BM_CHECK_MASK;
    case BM_SETCHECK: wnd.checked = wParam; break;
    case BM_SETSTATE: break;
    case BM_SETSTYLE: wnd.style = (wnd.style & ~BS_TYPEMASK) | (wParam & BS_TYPEMASK); break;
    default: return undefined;
  }
  emu.notifyControlOverlays();
  return 0;
}

function handleStaticMessage16(emu: Emulator, wnd: WindowInfo, message: number, wParam: number): number | undefined {
  if (message === STM_GETICON) return wnd.hImage ?? 0;
  if (message !== STM_SETICON) return undefined;
  const old = wnd.hImage ?? 0, icon = emu.handles.get<{ width?: number; height?: number }>(wParam);
  if (!icon) return 0;
  wnd.hImage = wParam;
  if ((wnd.style & SS_TYPEMASK) === SS_ICON && !wnd.width && !wnd.height) {
    wnd.width = icon.width ?? ICON_SIZE;
    wnd.height = icon.height ?? ICON_SIZE;
  }
  emu.notifyControlOverlays();
  return old;
}

function handleStatusBarMessage16(emu: Emulator, wnd: WindowInfo, message: number, wParam: number, lParam: number): number | undefined {
  const WM_SIZE = 0x0005;
  const SB_SETTEXT  = 0x0401; // Win16: WM_USER+1 (ANSI)
  const SB_SETPARTS = 0x0404; // Win16: WM_USER+4
  const SB_SIMPLE   = 0x0409; // Win16: WM_USER+9
  if (message === WM_SIZE) {
    const parentWnd = emu.handles.get<WindowInfo>(wnd.parent);
    if (parentWnd) {
      const { cw, ch } = getClientSize(parentWnd.style, parentWnd.hMenu !== 0, parentWnd.width, parentWnd.height, true);
      const statusH = wnd.height || 20;
      wnd.x = 0;
      wnd.y = ch - statusH;
      wnd.width = cw;
    }
    return 0;
  }
  if (message === SB_SETPARTS) {
    wnd.statusParts = [];
    const addr = emu.resolveFarPtr(lParam);
    // Win16 SB_SETPARTS: array of INT (16-bit signed) right-edge positions.
    // Value -1 means the part extends to the right edge of the window.
    // These are ABSOLUTE positions, not widths (Wine: status.c STATUSBAR_SetPartBounds).
    for (let i = 0; i < wParam; i++) {
      wnd.statusParts.push(emu.memory.readI16(addr + i * 2));
    }
    if (!wnd.statusTexts) wnd.statusTexts = [];
    emu.notifyControlOverlays();
    return 1;
  }
  if (message === SB_SETTEXT) {
    const part = wParam & 0xFF;
    if (!wnd.statusTexts) wnd.statusTexts = [];
    const addr = emu.resolveFarPtr(lParam);
    wnd.statusTexts[part] = addr ? emu.memory.readCString(addr) : '';
    emu.notifyControlOverlays();
    return 1;
  }
  if (message === SB_SIMPLE) return 1;
  if (message >= 0x0400 && message < 0x0500) return 0;
  return undefined;
}

/** The text of any window */
export function handleTextMessage16(emu: Emulator, wnd: WindowInfo, message: number, wParam: number, lParam: number): number | undefined {
  if (message === WM_GETTEXTLENGTH) return ansiLength(wnd.title ?? '');
  if (message === WM_GETTEXT) return emu.memory.writeAnsi(lParam, wnd.title ?? '', wParam);
  if (message !== WM_SETTEXT) return undefined;
  wnd.title = lParam ? emu.memory.readCString(lParam) : '';
  if (wnd.domInput) wnd.domInput.value = wnd.title;
  if (wnd.hwnd === emu.mainWindow) emu.onWindowChange?.(wnd);
  emu.notifyControlOverlays();
  return 1;
}

/** What the procedure of a system class makes of a message; undefined when it is left to DefWindowProc */
export function sendToSystemClass(emu: Emulator, hWnd: number, wnd: WindowInfo, message: number, wParam: number, lParam: number): number | undefined {
  const own = (() => {
    switch (effectiveClass(wnd)) {
      case 'BUTTON': return handleButtonMessage16(emu, wnd, message, wParam);
      case 'STATIC': return handleStaticMessage16(emu, wnd, message, wParam);
      case 'EDIT': return handleEditMessage16(emu, wnd, message, wParam, lParam);
      case 'LISTBOX': return handleListBoxMessage16(emu, wnd, message, wParam, lParam);
      case 'COMBOBOX': return handleComboBoxMessage16(emu, wnd, message, wParam, lParam);
      case 'MDICLIENT': return handleMdiClientMessage16(emu, hWnd, wnd, message, wParam, lParam);
      case 'MSCTLS_STATUSBAR': case 'MSCTLS_STATUSBAR32': return handleStatusBarMessage16(emu, wnd, message, wParam, lParam);
      default: return undefined;
    }
  })();
  return own ?? handleTextMessage16(emu, wnd, message, wParam, lParam);
}
