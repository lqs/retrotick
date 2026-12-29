import { cursorParent, setClassCursor } from './cursor';
import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import { setFocus } from './activation';
import {
  WM_CLOSE, WM_DESTROY, WM_PAINT, WM_ERASEBKGND, WM_SYSCOMMAND,
  WM_NCCREATE, WM_NCDESTROY, WM_NCCALCSIZE, WM_NCPAINT, WM_NCACTIVATE,
  WM_GETMINMAXINFO, WM_SHOWWINDOW, WM_ACTIVATE, WM_SETCURSOR, WM_NCHITTEST,
  WM_WINDOWPOSCHANGING, WM_WINDOWPOSCHANGED, WM_ACTIVATEAPP, WM_SIZE,
  SC_CLOSE, SC_MINIMIZE, SC_MAXIMIZE, SC_RESTORE,
  WM_SETTEXT, WM_GETTEXT, WM_GETTEXTLENGTH,
  WM_CTLCOLORMSGBOX, WM_CTLCOLOREDIT, WM_CTLCOLORLISTBOX, WM_CTLCOLORBTN, WM_CTLCOLORDLG,
  WM_CTLCOLORSCROLLBAR, WM_CTLCOLORSTATIC, WM_COMPAREITEM, WM_VKEYTOITEM, WM_CHARTOITEM,
  WM_QUERYDRAGICON, WM_INITDIALOG, WM_COMMAND,
  WA_INACTIVE, HTCLIENT, SYS_COLORS, COLOR_BTNFACE, IDCANCEL,
} from '../types';

/** Window data of the dialog class */
const DWL_MSGRESULT = 0, DWL_DLGPROC = 4;
/** Messages whose result a dialog procedure returns itself instead of via DWL_MSGRESULT */
const DIRECT_RESULT_MESSAGES = new Set([
  WM_CTLCOLORMSGBOX, WM_CTLCOLOREDIT, WM_CTLCOLORLISTBOX, WM_CTLCOLORBTN, WM_CTLCOLORDLG,
  WM_CTLCOLORSCROLLBAR, WM_CTLCOLORSTATIC, WM_COMPAREITEM, WM_VKEYTOITEM, WM_CHARTOITEM,
  WM_QUERYDRAGICON, WM_INITDIALOG,
]);

export function registerWndProc(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  // Module-level atom counter and dedup map for RegisterWindowMessage
  let nextMsgAtom = 0;
  const registeredMessages = new Map<string, number>();

  function registerMessage(name: string): number {
    let atom = registeredMessages.get(name);
    if (atom === undefined) {
      atom = 0xC000 + (nextMsgAtom++ & 0x3FFF);
      registeredMessages.set(name, atom);
    }
    return atom;
  }

  // Expose for use by other modules (e.g. comdlg32 FindTextW)
  emu.registerWindowMessage = registerMessage;

  const defWindowProc = (wide: boolean): number | undefined => {
    const hwnd = emu.readArg(0);
    const message = emu.readArg(1);
    const wParam = emu.readArg(2);
    const lParam = emu.readArg(3);

    switch (message) {
      case WM_SYSCOMMAND: {
        const scCmd = wParam & 0xFFF0;
        const scWnd = emu.handles.get<WindowInfo>(hwnd);
        if (scCmd === SC_CLOSE) {
          if (scWnd?.wndProc) {
            emu.callWndProc(scWnd.wndProc, hwnd, WM_CLOSE, 0, 0);
          }
        } else if (scCmd === SC_MINIMIZE) {
          if (scWnd) {
            scWnd.minimized = true;
            scWnd.maximized = false;
          }
        } else if (scCmd === SC_MAXIMIZE) {
          if (scWnd) {
            scWnd.maximized = true;
            scWnd.minimized = false;
          }
        } else if (scCmd === SC_RESTORE) {
          if (scWnd) {
            scWnd.minimized = false;
            scWnd.maximized = false;
          }
        }
        return 0;
      }
      case WM_CLOSE: {
        // Real Windows: DefWindowProc calls DestroyWindow(hwnd) synchronously
        const closeWnd = emu.handles.get<WindowInfo>(hwnd);
        if (closeWnd && closeWnd.wndProc) {
          emu.callWndProc(closeWnd.wndProc, hwnd, WM_DESTROY, 0, 0);
          emu.callWndProc(closeWnd.wndProc, hwnd, WM_NCDESTROY, 0, 0);
        }
        // Remove from parent's child list
        if (closeWnd && closeWnd.parent) {
          const parentWnd = emu.handles.get<WindowInfo>(closeWnd.parent);
          if (parentWnd?.childList) {
            const idx = parentWnd.childList.indexOf(hwnd);
            if (idx >= 0) parentWnd.childList.splice(idx, 1);
          }
        }
        if (hwnd === emu.mainWindow) {
          console.log(`[WND] mainWindow 0x${hwnd.toString(16)} destroyed via DefWindowProc(WM_CLOSE)`);
          emu.mainWindow = 0;
        }
        emu.handles.free(hwnd);
        return 0;
      }
      case WM_NCCREATE:
        return 1;
      case WM_NCDESTROY:
        return 0;
      case WM_NCCALCSIZE:
        return 0;
      case WM_NCACTIVATE:
        return 1;
      case WM_NCPAINT:
        return 0;
      case WM_NCHITTEST:
        return HTCLIENT;
      case WM_GETMINMAXINFO:
        return 0;
      case WM_ERASEBKGND: {
        const wnd = emu.handles.get<WindowInfo>(hwnd);
        if (wnd) {
          // NULL class background brush: the window manages its own background.
          // DefWindowProc must not erase and must return 0 (per MSDN).
          const hBrush = wnd.classInfo.hbrBackground;
          if (!hBrush) return 0;
          const brush = emu.getBrush(hBrush);
          if (brush?.isNull) return 0;
          const hdc = wParam;
          const dc = emu.getDC(hdc);
          if (dc) {
            const bgColor = brush ? brush.color : SYS_COLORS[COLOR_BTNFACE];
            const r = bgColor & 0xFF;
            const g = (bgColor >> 8) & 0xFF;
            const b = (bgColor >> 16) & 0xFF;
            dc.ctx.fillStyle = `rgb(${r},${g},${b})`;
            dc.ctx.fillRect(0, 0, dc.canvas.width, dc.canvas.height);
            emu.syncDCToCanvas(hdc);
          }
        }
        return 1;
      }
      case WM_PAINT: {
        // Default WM_PAINT: just validate the region
        const hdc = emu.beginPaint(hwnd);
        if (hdc) emu.endPaint(hwnd, hdc);
        return 0;
      }
      case WM_SETCURSOR: {
        const parent = cursorParent(emu, hwnd);
        if (!parent) return setClassCursor(emu, wParam, lParam);
        return emu.tailCallWndProc(parent.wndProc, parent.hwnd, message, wParam, lParam,
          handled => (handled ? 1 : setClassCursor(emu, wParam, lParam)));
      }
      case WM_SETTEXT:
      case WM_GETTEXT:
      case WM_GETTEXTLENGTH:
        return emu._handleBuiltinMessage?.(hwnd, message, wParam, lParam, wide) ?? 0;
      case WM_ACTIVATE: {
        const wnd = emu.handles.get<WindowInfo>(hwnd);
        if ((wParam & 0xFFFF) !== WA_INACTIVE && wnd && !wnd.minimized) setFocus(emu, hwnd);
        return 0;
      }
      case WM_ACTIVATEAPP:
      case WM_SHOWWINDOW:
      case WM_SIZE:
      case WM_WINDOWPOSCHANGING:
      case WM_WINDOWPOSCHANGED:
        return 0;
      default:
        return 0;
    }
  };
  user32.register('DefWindowProcA', 4, () => defWindowProc(false));
  user32.register('DefWindowProcW', 4, () => defWindowProc(true));

  user32.register('CallWindowProcA', 5, () => {
    const lpPrevWndFunc = emu.readArg(0);
    const hwnd = emu.readArg(1);
    const msg = emu.readArg(2);
    const wParam = emu.readArg(3);
    const lParam = emu.readArg(4);
    if (lpPrevWndFunc) {
      return emu.tailCallWndProc(lpPrevWndFunc, hwnd, msg, wParam, lParam);
    }
    return 0;
  });

  user32.register('CallWindowProcW', 5, emu.apiDefs.get('USER32.DLL:CallWindowProcA')?.handler!);

  // DefDlgProcA/W: default dialog procedure
  // Forwards messages to the dialog's dlgProc, then falls back to DefWindowProc
  const defDlgProc = () => {
    const hwnd = emu.readArg(0);
    const message = emu.readArg(1);
    const wParam = emu.readArg(2);
    const lParam = emu.readArg(3);
    const wnd = emu.handles.get<WindowInfo>(hwnd);

    // DWL_DLGPROC may have been updated via SetWindowLong
    const extra = wnd?.extraBytes;
    const extraLong = (offset: number) => extra && extra.length >= offset + 4
      ? (extra[offset] | (extra[offset + 1] << 8) | (extra[offset + 2] << 16) | (extra[offset + 3] << 24)) >>> 0 : 0;
    const dlgProc = extraLong(DWL_DLGPROC) || wnd?.dlgProc || 0;
    if (!dlgProc) return defaultDlgProcessing(hwnd, message, wParam, wnd);
    return emu.tailCallWndProc(dlgProc, hwnd, message, wParam, lParam, handled => {
      if (!handled) return defaultDlgProcessing(hwnd, message, wParam, wnd);
      return DIRECT_RESULT_MESSAGES.has(message) ? handled : extraLong(DWL_MSGRESULT);
    });
  };

  const defaultDlgProcessing = (hwnd: number, message: number, wParam: number, wnd: WindowInfo | null | undefined): number | undefined => {
    if (message === WM_CLOSE) {
      emu.postMessage(hwnd, WM_COMMAND, IDCANCEL, wnd?.children?.get(IDCANCEL) ?? 0);
      return 0;
    }

    // For dialogs, WM_ERASEBKGND uses COLOR_BTNFACE (via WM_CTLCOLORDLG default)
    if (message === WM_ERASEBKGND && wnd) {
      const hdc = wParam;
      const dc = emu.getDC(hdc);
      if (dc) {
        const bgColor = SYS_COLORS[COLOR_BTNFACE];
        const r = bgColor & 0xFF, g = (bgColor >> 8) & 0xFF, b = (bgColor >> 16) & 0xFF;
        dc.ctx.fillStyle = `rgb(${r},${g},${b})`;
        dc.ctx.fillRect(0, 0, dc.canvas.width, dc.canvas.height);
        emu.syncDCToCanvas(hdc);
      }
      return 1;
    }

    // dlgProc didn't handle it — use DefWindowProc behavior
    const defWndProc = emu.apiDefs.get('USER32.DLL:DefWindowProcA')?.handler!;
    return defWndProc(emu);
  };
  user32.register('DefDlgProcA', 4, defDlgProc);
  user32.register('DefDlgProcW', 4, defDlgProc);

  user32.register('DefFrameProcA', 5, () => 0);
  user32.register('DefFrameProcW', 5, () => 0);
  user32.register('DefMDIChildProcA', 4, () => 0);
  user32.register('DefMDIChildProcW', 4, () => 0); // MDI child proc, return 0
  user32.register('RegisterWindowMessageA', 1, () => {
    const lpString = emu.readArg(0);
    const name = emu.memory.readCString(lpString);
    return registerMessage(name);
  });
  user32.register('RegisterWindowMessageW', 1, () => {
    const lpString = emu.readArg(0);
    const name = emu.memory.readUTF16String(lpString);
    return registerMessage(name);
  });
  user32.register('RegisterClipboardFormatA', 1, () => {
    const lpString = emu.readArg(0);
    const name = emu.memory.readCString(lpString);
    return registerMessage(name);
  });
  user32.register('RegisterClipboardFormatW', 1, () => {
    const lpString = emu.readArg(0);
    const name = emu.memory.readUTF16String(lpString);
    return registerMessage(name);
  });
  user32.register('TranslateMDISysAccel', 2, () => 0);
}
