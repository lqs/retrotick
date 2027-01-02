import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import { currentStyle, getClientSize } from './_helpers';
import { WS_VISIBLE } from '../types';
import { refreshSecondaryWindow } from './top-level';

const GWL_WNDPROC = -4;
const GWL_HWNDPARENT = -8;

export function registerWindowLong(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  // A program that puts its own procedure before the built-in one passes on the text it gets
  const procedureOf = (wnd: WindowInfo, wide: boolean): number =>
    (wnd.wndProc && wnd.wndProc !== emu._builtinWndProcA && wnd.wndProc !== emu._builtinWndProcW ? wnd.wndProc : wide ? emu._builtinWndProcW : emu._builtinWndProcA);

  const getWindowLong = (wide: boolean) => () => {
    const hwnd = emu.readArg(0);
    const index = emu.readArg(1) | 0;
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!wnd) return 0;

    if (index === -16) return currentStyle(wnd); // GWL_STYLE
    if (index === -20) return wnd.exStyle; // GWL_EXSTYLE
    if (index === -21) return wnd.userData; // GWL_USERDATA
    if (index === GWL_WNDPROC) return procedureOf(wnd, wide);
    if (index === GWL_HWNDPARENT) return wnd.parent;
    if (index === -12) return wnd.controlId ?? 0; // GWL_ID
    if (index === -6) return wnd.classInfo?.hInstance ?? emu.pe?.imageBase ?? 0; // GWL_HINSTANCE

    // Positive index: extra bytes
    if (index >= 0 && index + 4 <= wnd.extraBytes.length) {
      return (wnd.extraBytes[index] | (wnd.extraBytes[index + 1] << 8) |
        (wnd.extraBytes[index + 2] << 16) | (wnd.extraBytes[index + 3] << 24)) >>> 0;
    }
    return 0;
  };
  user32.register('GetWindowLongA', 2, getWindowLong(false));
  user32.register('GetWindowLongW', 2, getWindowLong(true));

  // The 16-bit words exist for the extra bytes alone
  const wordAt = (bytes: Uint8Array | undefined, index: number) => (bytes && index >= 0 && index + 2 <= bytes.length ? bytes[index] | (bytes[index + 1] << 8) : 0);
  user32.register('GetWindowWord', 2, () => wordAt(emu.handles.get<WindowInfo>(emu.readArg(0))?.extraBytes, emu.readArg(1) | 0));
  user32.register('SetWindowWord', 3, () => {
    const bytes = emu.handles.get<WindowInfo>(emu.readArg(0))?.extraBytes, index = emu.readArg(1) | 0, old = wordAt(bytes, index);
    if (bytes && index >= 0 && index + 2 <= bytes.length) bytes.set([emu.readArg(2) & 0xFF, (emu.readArg(2) >>> 8) & 0xFF], index);
    return old;
  });

  const setWindowLong = (wide: boolean) => () => {
    const hwnd = emu.readArg(0);
    const index = emu.readArg(1) | 0;
    const value = emu.readArg(2);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!wnd) return 0;

    let old = 0;
    if (index === GWL_WNDPROC) {
      old = procedureOf(wnd, wide);
      wnd.unicode = wide;
      wnd.wndProc = value === emu._builtinWndProcA || value === emu._builtinWndProcW ? 0 : value;
    }
    else if (index === -16) {
      old = currentStyle(wnd);
      wnd.style = value;
      wnd.visible = !!(value & WS_VISIBLE);
      if (hwnd === emu.mainWindow) {
        const { cw, ch } = getClientSize(wnd.style, wnd.hMenu !== 0, wnd.width, wnd.height, wnd.win16, wnd.shaped);
        emu.setupCanvasSize(cw, ch);
        emu.onWindowChange?.(wnd);
      } else {
        refreshSecondaryWindow(emu, hwnd);
      }
    }
    else if (index === GWL_HWNDPARENT) { old = wnd.parent; wnd.parent = value; }
    else if (index === -12) { old = wnd.controlId ?? 0; wnd.controlId = value; } // GWL_ID
    else if (index === -20) { old = wnd.exStyle; wnd.exStyle = value; }
    else if (index === -21) { old = wnd.userData; wnd.userData = value; }
    else if (index >= 0 && index + 4 <= wnd.extraBytes.length) {
      old = (wnd.extraBytes[index] | (wnd.extraBytes[index + 1] << 8) |
        (wnd.extraBytes[index + 2] << 16) | (wnd.extraBytes[index + 3] << 24)) >>> 0;
      wnd.extraBytes[index] = value & 0xFF;
      wnd.extraBytes[index + 1] = (value >> 8) & 0xFF;
      wnd.extraBytes[index + 2] = (value >> 16) & 0xFF;
      wnd.extraBytes[index + 3] = (value >> 24) & 0xFF;
    }
    return old;
  };
  user32.register('SetWindowLongA', 3, setWindowLong(false));
  user32.register('SetWindowLongW', 3, setWindowLong(true));

  const getPropKey = (namePtr: number, wide: boolean): string => {
    if (namePtr < 0x10000) return `#ATOM:${namePtr}`;
    return wide ? emu.memory.readUTF16String(namePtr) : emu.memory.readCString(namePtr);
  };

  user32.register('SetPropA', 3, () => {
    const hwnd = emu.readArg(0);
    const namePtr = emu.readArg(1);
    const value = emu.readArg(2);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!wnd) return 0;
    if (!wnd.props) wnd.props = new Map();
    wnd.props.set(getPropKey(namePtr, false), value);
    return 1;
  });

  user32.register('GetPropA', 2, () => {
    const hwnd = emu.readArg(0);
    const namePtr = emu.readArg(1);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    return wnd?.props?.get(getPropKey(namePtr, false)) ?? 0;
  });

  user32.register('RemovePropA', 2, () => {
    const hwnd = emu.readArg(0);
    const namePtr = emu.readArg(1);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    const key = getPropKey(namePtr, false);
    const val = wnd?.props?.get(key) ?? 0;
    wnd?.props?.delete(key);
    return val;
  });

  user32.register('SetPropW', 3, () => {
    const hwnd = emu.readArg(0);
    const namePtr = emu.readArg(1);
    const value = emu.readArg(2);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!wnd) return 0;
    if (!wnd.props) wnd.props = new Map();
    wnd.props.set(getPropKey(namePtr, true), value);
    return 1;
  });

  user32.register('GetPropW', 2, () => {
    const hwnd = emu.readArg(0);
    const namePtr = emu.readArg(1);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    return wnd?.props?.get(getPropKey(namePtr, true)) ?? 0;
  });

  user32.register('RemovePropW', 2, () => {
    const hwnd = emu.readArg(0);
    const namePtr = emu.readArg(1);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    const key = getPropKey(namePtr, true);
    const val = wnd?.props?.get(key) ?? 0;
    wnd?.props?.delete(key);
    return val;
  });
}
