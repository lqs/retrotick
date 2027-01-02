import { closeFindDialog } from '../comdlg/find-text16';
import { placeOf, uncover } from '../../update-area';
import type { Emulator } from '../../emulator';
import { WM_DESTROY, WM_NCDESTROY, WS_CHILD } from '../types';
import { promoteRemaining } from './top-level';
import { releaseActivation } from './activation';
import type { WindowInfo } from './types';

type Next = () => number | undefined;
type Send = (target: WindowInfo, message: number, next: Next) => number | undefined;

/** Does something with one after the other, which may take its time, and goes on then */
const each = <T>(all: T[], act: (one: T, next: Next) => number | undefined, next: Next): number | undefined => {
  const [one, ...rest] = all;
  return all.length ? act(one, () => each(rest, act, next)) : next();
};

function destroy(emu: Emulator, hwnd: number, sendTo: Send, then: (destroyed: boolean) => number | undefined): number | undefined {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd) return then(false);
  const send: Send = (target, message, next) => (target.wndProc ? sendTo(target, message, next) : next());
  const owned = wnd.style & WS_CHILD ? [] : [...emu.handles.findByType<WindowInfo>('window')].filter(([, info]) => info.parent === hwnd && !(info.style & WS_CHILD)).map(([handle]) => handle);
  const children = (parent: WindowInfo): WindowInfo[] =>
    [...parent.childList ?? [], ...(parent.comboList ? [parent.comboList] : [])].map(child => emu.handles.get<WindowInfo>(child)).filter(child => !!child);

  // Every window hears of it from the top down, and is gone from the bottom up
  const announce = (target: WindowInfo, next: Next): number | undefined => send(target, WM_DESTROY, () =>
    each(children(target), (child, goOn) => (emu.handles.get(child.hwnd) ? announce(child, goOn) : goOn()), next));
  const remove = (target: WindowInfo, next: Next): number | undefined => each(children(target), remove, () => {
    if (!emu.handles.get(target.hwnd)) return next();
    return send(target, WM_NCDESTROY, () => { unlink(target); return next(); });
  });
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
  return each(owned, (one, next) => destroy(emu, one, sendTo, next), () => {
    const place = placeOf(wnd), wasMain = hwnd === emu.mainWindow && wnd.visible;
    // Another window is active, and has the focus, before this one hears that it ends
    releaseActivation(emu, hwnd, wnd);
    return announce(wnd, () => remove(wnd, () => {
      uncover(emu, wnd, place);
      if (wasMain && !emu.mainWindow) promoteRemaining(emu);
      if (wnd.visible && emu.mainWindow) emu.notifyControlOverlays();
      return then(true);
    }));
  });
}

/** Destroy a window with everything that belongs to it: its children, and the windows it owns */
export function destroyWindow(emu: Emulator, hwnd: number): boolean {
  let result = false;
  destroy(emu, hwnd, (target, message, next) => { emu.callWndProc(target.wndProc, target.hwnd, message, 0, 0); return next(); }, destroyed => { result = destroyed; return 0; });
  return result;
}

/** The same as the last step of an API: programs wait for their threads when a window ends */
export const destroyWindowThen = (emu: Emulator, hwnd: number, then: (destroyed: boolean) => number | undefined): number | undefined =>
  destroy(emu, hwnd, (target, message, next) => emu.tailCallWndProc(target.wndProc, target.hwnd, message, 0, 0, next), then);
