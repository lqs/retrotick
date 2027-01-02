import { closeFindDialog } from '../comdlg/find-text16';
import { placeOf, uncover } from '../../update-area';
import type { Emulator } from '../../emulator';
import { WM_DESTROY, WM_NCDESTROY, WS_CHILD } from '../types';
import { promoteRemaining } from './top-level';
import { releaseActivation } from './activation';
import type { WindowInfo } from './types';

/** Destroy a window with everything that belongs to it: its children, and the windows it owns */
export function destroyWindow(emu: Emulator, hwnd: number): boolean {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd) return false;
  if (!(wnd.style & WS_CHILD)) {
    for (const [owned, info] of emu.handles.findByType<WindowInfo>('window')) {
      if (info.parent === hwnd && !(info.style & WS_CHILD)) destroyWindow(emu, owned);
    }
  }
  const send = (target: WindowInfo, message: number) => { if (target.wndProc) emu.callWndProc(target.wndProc, target.hwnd, message, 0, 0); };
  const children = (parent: WindowInfo): WindowInfo[] =>
    [...parent.childList ?? [], ...(parent.comboList ? [parent.comboList] : [])].map(child => emu.handles.get<WindowInfo>(child)).filter(child => !!child);

  // Every window hears of it from the top down, and is gone from the bottom up
  const announce = (target: WindowInfo) => {
    send(target, WM_DESTROY);
    for (const child of children(target)) if (emu.handles.get(child.hwnd)) announce(child);
  };
  const remove = (target: WindowInfo) => {
    for (const child of children(target)) remove(child);
    if (!emu.handles.get(target.hwnd)) return;
    send(target, WM_NCDESTROY);
    unlink(target);
  };
  const unlink = (target: WindowInfo) => {
    if (emu.capturedWindow === target.hwnd) emu.capturedWindow = 0;
    if (emu.lockedWindow === target.hwnd) emu.lockedWindow = 0;
    const parent = emu.handles.get<WindowInfo>(target.parent);
    const index = parent?.childList?.indexOf(target.hwnd) ?? -1;
    if (index >= 0) parent!.childList!.splice(index, 1);
    if (target.controlId !== undefined && parent?.children?.get(target.controlId) === target.hwnd) parent.children.delete(target.controlId);
    if (target.hwnd === emu.mainWindow) { // the next window shown takes its place
      console.log(`[WND] mainWindow 0x${target.hwnd.toString(16)} destroyed, clearing`);
      emu.mainWindow = 0;
    }
    if (emu.caret?.hwnd === target.hwnd) emu.caret = null;
    closeFindDialog(emu, target.hwnd);
    if (emu.focusedWindow === target.hwnd) emu.focusedWindow = 0;
    const hdc = emu.windowDCs.get(target.hwnd);
    if (hdc) { emu.handles.free(hdc); emu.windowDCs.delete(target.hwnd); }
    emu.handles.free(target.hwnd);
  };
  const place = placeOf(wnd), wasMain = hwnd === emu.mainWindow && wnd.visible;
  // Another window is active, and has the focus, before this one hears that it ends
  releaseActivation(emu, hwnd, wnd);
  announce(wnd);
  remove(wnd);
  uncover(emu, wnd, place);
  if (wasMain && !emu.mainWindow) promoteRemaining(emu);
  if (wnd.visible && emu.mainWindow) emu.notifyControlOverlays();
  return true;
}
