import { writeWindowText } from './window-text';
import type { Emulator } from '../../emulator';
import { programWithId, terminateProgram } from '../../process-registry';
import { ERROR_FILE_NOT_FOUND, ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER, WM_CLOSE, WS_CHILD } from '../types';
import { childrenOf, isWindow } from './find-window';
import { activateWindow } from './activation';
import type { WindowInfo } from './types';

/** There is one window station, with one desktop */
const STATION = 'WinSta0', DESKTOP = 'Default', STATION_TYPE = 'WindowStation', DESKTOP_TYPE = 'Desktop';
const UOI_FLAGS = 1, UOI_NAME = 2, UOI_TYPE = 3, UOI_USER_SID = 4;
const USEROBJECTFLAGS_SIZE = 12, WSF_VISIBLE = 1;
const SW_RESTORE = 9;
/** A program that does not take the message to close for this long does not respond */
const HUNG_AFTER_MS = 5000;

/** The top-level windows of all programs */
function allWindows(emu: Emulator): number[] {
  const others = emu.session.others(emu).filter(other => !other.isNE && !other.halted)
    .flatMap(other => other.handles.findByType<WindowInfo>('window')).filter(([, wnd]) => !(wnd.style & WS_CHILD)).map(([hwnd]) => hwnd);
  return [...childrenOf(emu, 0), ...others, ...emu.processRegistry?.win16Windows() ?? []];
}

export function registerDesktops(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');
  const fail = (error: number): number => { emu.lastError = error; return 0; };

  /** Calls `callback` for one after the other until it returns FALSE. It may wait for other programs. */
  const enumerate = (calls: (() => number[] | null)[], callback: number, done: (result: number) => number = result => result): number | undefined => {
    if (!callback) return done(fail(ERROR_INVALID_PARAMETER));
    const next = (index: number): number | undefined => {
      if (index >= calls.length) return done(1);
      const args = calls[index]();
      return args ? emu.tailCall(callback, args, goOn => (goOn ? next(index + 1) : done(0))) : next(index + 1);
    };
    return next(0);
  };
  const enumerateWindows = (callback: number, parameter: number) =>
    enumerate(allWindows(emu).map(hwnd => () => (isWindow(emu, hwnd) ? [hwnd, parameter] : null)), callback);

  const object = (type: string, name: string): number => emu.handles.findByType<{ name: string }>(type).find(([, known]) => known.name === name)?.[0]
    ?? emu.handles.alloc(type, { name });
  const station = () => object('windowStation', STATION), desktop = () => object('desktop', DESKTOP);
  const close = (type: string) => () => (emu.handles.getType(emu.readArg(0)) === type ? 1 : fail(ERROR_INVALID_HANDLE));

  user32.register('GetProcessWindowStation', 0, station);
  user32.register('SetProcessWindowStation', 1, close('windowStation'));
  user32.register('CloseWindowStation', 1, close('windowStation'));
  user32.register('GetThreadDesktop', 1, desktop);
  user32.register('OpenInputDesktop', 3, desktop);
  user32.register('SetThreadDesktop', 1, close('desktop'));
  user32.register('SwitchDesktop', 1, close('desktop'));
  user32.register('CloseDesktop', 1, close('desktop'));

  user32.register('EnumWindows', 2, () => enumerateWindows(emu.readArg(0), emu.readArg(1)));
  user32.register('EnumDesktopWindows', 3, () => enumerateWindows(emu.readArg(1), emu.readArg(2)));

  for (const suffix of ['A', 'W']) {
    const wide = suffix === 'W';
    const read = (address: number) => (address ? wide ? emu.memory.readUTF16String(address) : emu.memory.readCString(address) : '');
    const size = (text: string) => (text.length + 1) * (wide ? 2 : 1);
    const write = (address: number, text: string) => { if (wide) emu.memory.writeUTF16String(address, text); else emu.memory.writeCString(address, text); };
    const open = (name: string, known: () => number) => () => (read(emu.readArg(0)).toLowerCase() === name.toLowerCase() ? known() : fail(ERROR_FILE_NOT_FOUND));
    const nameTo = (name: string, callback: number, parameter: number) => {
      const address = emu.allocHeap(size(name));
      write(address, name);
      return enumerate([() => [address, parameter]], callback, result => { emu.callApi('KERNEL32.DLL:HeapFree', 0, 0, address); return result; });
    };

    user32.register(`OpenWindowStation${suffix}`, 3, open(STATION, station));
    user32.register(`OpenDesktop${suffix}`, 4, open(DESKTOP, desktop));
    user32.register(`EnumWindowStations${suffix}`, 2, () => nameTo(STATION, emu.readArg(0), emu.readArg(1)));
    user32.register(`EnumDesktops${suffix}`, 3, () => nameTo(DESKTOP, emu.readArg(1), emu.readArg(2)));
    user32.register(`GetUserObjectInformation${suffix}`, 5, () => { // (object, index, buffer, length, needed)
      const [handle, index, buffer, length, needed] = [0, 1, 2, 3, 4].map(i => emu.readArg(i)), type = emu.handles.getType(handle);
      if (type !== 'windowStation' && type !== 'desktop') return fail(ERROR_INVALID_HANDLE);
      const text = index === UOI_NAME ? emu.handles.get<{ name: string }>(handle)!.name
        : index === UOI_TYPE ? (type === 'desktop' ? DESKTOP_TYPE : STATION_TYPE) : null;
      if (text === null && index !== UOI_FLAGS && index !== UOI_USER_SID) return fail(ERROR_INVALID_PARAMETER);
      const bytes = text !== null ? size(text) : index === UOI_FLAGS ? USEROBJECTFLAGS_SIZE : 0; // no user is logged on
      if (needed) emu.memory.writeU32(needed, bytes);
      if (length < bytes) return fail(ERROR_INSUFFICIENT_BUFFER);
      if (text !== null) write(buffer, text);
      else if (bytes) [0, 0, WSF_VISIBLE].forEach((value, i) => emu.memory.writeU32(buffer + i * 4, value));
      return 1;
    });
  }

  // --- Tasks ---

  user32.register('InternalGetWindowText', 3, () => writeWindowText(emu, emu.handles.get<WindowInfo>(emu.readArg(0))?.title ?? '', emu.readArg(1), emu.readArg(2), true));
  const show = () => { // (window)
    const hwnd = emu.readArg(0), showWindow = emu._kernelGetProcThunk?.('USER32.DLL', 'ShowWindow');
    return showWindow && emu.handles.get<WindowInfo>(hwnd)?.minimized ? emu.tailCall(showWindow, [hwnd, SW_RESTORE], () => 1) : 1;
  };
  user32.register('OpenIcon', 1, show);
  user32.register('SwitchToThisWindow', 2, () => {
    if (emu.handles.getType(emu.readArg(0)) === 'window') activateWindow(emu, emu.readArg(0));
    return show();
  });
  user32.register('IsHungAppWindow', 1, () => 0);

  user32.register('EndTask', 3, () => { // (window, shutDown, force)
    const hwnd = emu.readArg(0), force = emu.readArg(2);
    const win16 = emu.processRegistry?.win16Window(hwnd), foreign = win16 ?? emu.session.foreignWindow(emu, hwnd);
    if (!foreign) {
      if (emu.handles.getType(hwnd) !== 'window') return 0;
      emu.postMessage(hwnd, WM_CLOSE, 0, 0);
      return 1;
    }
    const { emu: program, wnd } = foreign;
    program.endedFromOutside = true;
    if (win16) program.postMessage(wnd.hwnd, WM_CLOSE, 0, 0);
    else {
      // One that asks its user something answers late, too: only `force` ends it then
      const timer = force ? setTimeout(() => { if (programWithId(emu, program.pid) === program) terminateProgram(program, 1); }, HUNG_AFTER_MS) : undefined;
      emu.session.send(emu, program, wnd, [wnd.hwnd, WM_CLOSE, 0, 0], () => clearTimeout(timer));
    }
    return 1;
  });
}
