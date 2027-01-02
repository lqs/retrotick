import { classNameOf } from './_helpers';
import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import { WS_CHILD } from '../types';

export function isWindow(emu: Emulator, hwnd: number): boolean {
  if (emu.handles.getType(hwnd) === 'window') return true;
  return !!(emu.session.foreignWindow(emu, hwnd) ?? emu.processRegistry?.win16Window(hwnd));
}

/** Visible itself, and not inside a hidden parent */
export function isWindowVisible(emu: Emulator, hwnd: number): boolean {
  let wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd) return false;
  while (wnd) {
    if (!wnd.visible) return false;
    if (!(wnd.style & WS_CHILD)) return true;
    wnd = emu.handles.get<WindowInfo>(wnd.parent);
  }
  return true;
}

/** Child windows of a parent; the top-level windows for 0 */
export function childrenOf(emu: Emulator, parent: number): number[] {
  const stacked = parent ? emu.handles.get<WindowInfo>(parent)?.childList : null;
  if (stacked) return stacked.filter(hwnd => { const wnd = emu.handles.get<WindowInfo>(hwnd); return !!wnd && !!(wnd.style & WS_CHILD); });
  return emu.handles.findByType<WindowInfo>('window')
    .filter(([, w]) => (w.style & WS_CHILD ? w.parent : 0) === parent)
    .map(([hwnd]) => hwnd);
}

export function descendantsOf(emu: Emulator, parent: number): number[] {
  return childrenOf(emu, parent).flatMap(hwnd => [hwnd, ...descendantsOf(emu, hwnd)]);
}

export function registerFindWindow(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  /** First of the windows with the given class (name or atom) and title; null pointers match any */
  const findMatch = (windows: number[], classPtr: number, titlePtr: number, wide: boolean): number => {
    const read = (ptr: number) => wide ? emu.memory.readUTF16String(ptr) : emu.memory.readCString(ptr);
    const className = !classPtr ? null
      : (classPtr < 0x10000 ? emu.atomToClassName.get(classPtr) ?? '' : read(classPtr)).toUpperCase();
    const title = titlePtr ? read(titlePtr).toUpperCase() : null;
    return windows.find(hwnd => {
      const wnd = emu.handles.get<WindowInfo>(hwnd)!;
      return (className === null || classNameOf(wnd).toUpperCase() === className)
        && (title === null || (wnd.title ?? '').toUpperCase() === title);
    }) ?? 0;
  };

  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    user32.register(`FindWindow${suffix}`, 2, () =>
      findMatch(childrenOf(emu, 0), emu.readArg(0), emu.readArg(1), wide));

    // FindWindowEx(hwndParent, hwndChildAfter, lpszClass, lpszWindow)
    user32.register(`FindWindowEx${suffix}`, 4, () => {
      const after = emu.readArg(1);
      let windows = childrenOf(emu, emu.readArg(0));
      if (after) {
        const index = windows.indexOf(after);
        if (index < 0) return 0;
        windows = windows.slice(index + 1);
      }
      return findMatch(windows, emu.readArg(2), emu.readArg(3), wide);
    });
  }

  const enumerate = (windows: number[], callback: number, parameter: number): number => {
    if (!callback) return 0;
    for (const hwnd of windows) {
      if (!isWindow(emu, hwnd)) continue; // destroyed by an earlier callback
      if (!emu.callCallback(callback, [hwnd, parameter])) break;
    }
    return 1;
  };

  user32.register('EnumChildWindows', 3, () => {
    const parent = emu.readArg(0);
    const callback = emu.readArg(1);
    const lParam = emu.readArg(2);
    return enumerate(parent ? descendantsOf(emu, parent) : childrenOf(emu, 0), callback, lParam);
  });

  user32.register('EnumThreadWindows', 3, () => { // (thread, callback, parameter)
    const [thread, callback, parameter] = [0, 1, 2].map(i => emu.readArg(i));
    const ofThread = (hwnd: number) => emu.handles.get<WindowInfo>(hwnd)?.ownerThreadId === thread;
    return enumerate(childrenOf(emu, 0).filter(ofThread), callback, parameter);
  });

  user32.register('IsWindow', 1, () => isWindow(emu, emu.readArg(0)) ? 1 : 0);
  user32.register('IsWindowVisible', 1, () => isWindowVisible(emu, emu.readArg(0)) ? 1 : 0);
  user32.register('WindowFromDC', 1, () => emu.getDC(emu.readArg(0))?.hwnd ?? 0);
}
