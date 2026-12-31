import type { Emulator } from '../../emulator';
import { renderChildControls } from '../../emu-render';
import { brushFill } from '../../win32/gdi32/brush-fill';
import type { WindowInfo } from '../../win32/user32/types';
import { COLOR_BTNFACE, IDCANCEL, SC_CLOSE, WM_CLOSE, WM_COMMAND, WM_ERASEBKGND, WM_PAINT, WM_SYSCOMMAND } from '../../win32/types';
import { wideHandle } from '../shared';

const WM_CTLCOLOR = 0x0019, CTLCOLOR_DLG = 4;

/** What Windows does with the messages that the procedure of a dialog leaves to it */
export function defaultDialogMessage(emu: Emulator, hwnd: number, message: number, wParam: number): number {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd) return 0;
  switch (message) {
    case WM_SYSCOMMAND: if ((wParam & 0xFFF0) === SC_CLOSE) emu.postMessage(hwnd, WM_CLOSE, 0, 0); return 0;
    case WM_CLOSE: emu.postMessage(hwnd, WM_COMMAND, IDCANCEL, wnd.children?.get(IDCANCEL) ?? 0); return 0;
    case WM_PAINT: renderChildControls(emu, hwnd); return 0;
    case WM_ERASEBKGND: break;
    default: return 0;
  }
  const dc = emu.getDC(wParam);
  if (!dc) return 0;
  // The program may choose the brush
  const chosen = wnd.dlgProc ? (emu.callWndProc16(wnd.dlgProc, hwnd, WM_CTLCOLOR, wParam, (CTLCOLOR_DLG << 16) | hwnd) ?? 0) & 0xFFFF : 0;
  const brush = (chosen && emu.getBrush(wideHandle(chosen))) || emu.getBrush(COLOR_BTNFACE + 1);
  if (!brush || brush.isNull) return 0;
  dc.ctx.fillStyle = brushFill(dc, brush);
  dc.ctx.fillRect(0, 0, wnd.width, wnd.height);
  emu.syncDCToCanvas(wParam);
  return 1;
}

/** Sends a message to the procedure of a modeless dialog, then handles it here when that did not */
export function dispatchToDialog(emu: Emulator, dialog: WindowInfo, hwnd: number, message: number, wParam: number, lParam: number): number {
  return ((emu.callWndProc16(dialog.wndProc, hwnd, message, wParam, lParam) ?? 0) & 0xFFFF) || defaultDialogMessage(emu, hwnd, message, wParam);
}
