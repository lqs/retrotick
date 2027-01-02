import { closeFindDialog } from '../../win32/comdlg/find-text16';
import type { Emulator } from '../../emulator';
import type { WindowInfo } from '../../win32/user32/types';
import { WM_DESTROY, WM_NCDESTROY, WS_CHILD } from '../../win32/types';

/** Ends a window: it hears of that first, then the windows inside it */
export function destroyWindow16(emu: Emulator, hwnd: number): void {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd) return;
  if (wnd.wndProc) emu.callWndProc16(wnd.wndProc, hwnd, WM_DESTROY, 0, 0);
  for (const child of [...wnd.childList ?? []]) destroyWindow16(emu, child);
  if (wnd.wndProc) emu.callWndProc16(wnd.wndProc, hwnd, WM_NCDESTROY, 0, 0);

  const parent = emu.handles.get<WindowInfo>(wnd.parent), at = parent?.childList?.indexOf(hwnd) ?? -1;
  if (at >= 0) parent!.childList!.splice(at, 1);
  if (wnd.controlId !== undefined && parent?.children?.get(wnd.controlId) === hwnd) parent.children.delete(wnd.controlId);
  if (emu.focusedWindow === hwnd) emu.focusedWindow = 0;
  if (emu.capturedWindow === hwnd) emu.capturedWindow = 0;
  if (emu.mainWindow === hwnd) emu.mainWindow = 0;
  closeFindDialog(emu, hwnd);
  emu.handles.free(hwnd);
  if (!(wnd.style & WS_CHILD)) emu.notifyControlOverlays();
}
