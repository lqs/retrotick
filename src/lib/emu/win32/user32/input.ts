import type { Emulator } from '../../emulator';
import { loadSettings, getKeyboardLayout } from '../../../regional-settings';
import { WM_CAPTURECHANGED } from '../types';
import type { WindowInfo } from './types';
import { keyName, keyToAscii, mapVirtualKey, oemKeyScan, vkKeyScan } from '../../key-translation';

export function registerInput(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  /** Give the mouse to a window; the one that had it is told */
  const capture = (hwnd: number, answer: (before: number) => number): number | undefined => {
    const before = emu.capturedWindow, wnd = emu.handles.get<WindowInfo>(before);
    emu.capturedWindow = hwnd;
    return wnd?.wndProc && before !== hwnd ? emu.tailCallWndProc(wnd.wndProc, before, WM_CAPTURECHANGED, 0, hwnd, () => answer(before)) : answer(before);
  };
  user32.register('SetCapture', 1, () => {
    const hwnd = emu.readArg(0);
    return hwnd && !emu.handles.get<WindowInfo>(hwnd) ? 0 : capture(hwnd, before => before);
  });

  user32.register('ReleaseCapture', 0, () => capture(0, () => 1));

  user32.register('GetCapture', 0, () => {
    return emu.capturedWindow;
  });

  user32.register('GetKeyState', 1, () => {
    const vk = emu.readArg(0) & 0xFF;
    return emu.isKeyDown(vk) ? 0x8000 : 0;
  });
  user32.register('GetAsyncKeyState', 1, () => {
    const vk = emu.readArg(0) & 0xFF;
    return emu.keyStates.has(vk) ? 0x8000 : 0;
  });
  // GetKeyboardState(lpKeyState) — fills 256-byte array with key states
  user32.register('GetKeyboardState', 1, () => {
    const ptr = emu.readArg(0);
    for (let i = 0; i < 256; i++) {
      emu.memory.writeU8(ptr + i, emu.isKeyDown(i) ? 0x80 : 0);
    }
    return 1;
  });

  user32.register('SetKeyboardState', 1, () => { // (state)
    const state = emu.readArg(0);
    for (let vk = 0; vk < 256; vk++) {
      if (emu.memory.readU8(state + vk) & 0x80) emu.keyStates.add(vk); else emu.keyStates.delete(vk);
    }
    return 1;
  });
  // The browser already gives the primary button as the left one
  user32.register('SwapMouseButton', 1, () => 0);

  // MapVirtualKey(uCode, uMapType), MapVirtualKeyEx(uCode, uMapType, dwhkl)
  for (const [name, argCount] of [['MapVirtualKeyA', 2], ['MapVirtualKeyW', 2], ['MapVirtualKeyExA', 3], ['MapVirtualKeyExW', 3]] as const) {
    user32.register(name, argCount, () => mapVirtualKey(emu.readArg(0), emu.readArg(1)));
  }

  // GetKeyNameText(lParam, lpString, cchSize) → length
  const getKeyNameText = (wide: boolean) => () => {
    const [lParam, buffer, size] = [0, 1, 2].map(i => emu.readArg(i));
    if (!buffer || size <= 0) return 0;
    const name = keyName(lParam).slice(0, size - 1);
    if (!wide) return emu.memory.writeCString(buffer, name);
    emu.memory.writeUTF16String(buffer, name);
    return name.length;
  };
  user32.register('GetKeyNameTextA', 3, getKeyNameText(false));
  user32.register('GetKeyNameTextW', 3, getKeyNameText(true));

  user32.register('VkKeyScanA', 1, () => vkKeyScan(String.fromCharCode(emu.readArg(0) & 0xFF)));
  user32.register('VkKeyScanW', 1, () => vkKeyScan(String.fromCharCode(emu.readArg(0) & 0xFFFF)));
  user32.register('OemKeyScan', 1, () => oemKeyScan(emu.readArg(0) & 0xFF));

  // ToAscii(uVirtKey, uScanCode, lpKeyState, lpChar, uFlags) → number of characters
  const translateKey = () => {
    const [vk, scanCode, keyState] = [0, 1, 2].map(i => emu.readArg(i));
    return keyToAscii(vk, scanCode, key => keyState ? emu.memory.readU8(keyState + key) : 0);
  };
  const toAscii = () => {
    const code = translateKey();
    if (code < 0) return 0;
    emu.memory.writeU16(emu.readArg(3), code);
    return 1;
  };
  user32.register('ToAscii', 5, toAscii);
  user32.register('ToAsciiEx', 6, toAscii);

  // ToUnicode(wVirtKey, wScanCode, lpKeyState, pwszBuff, cchBuff, wFlags) → number of characters
  const toUnicode = () => {
    const code = translateKey();
    if (code < 0 || (emu.readArg(4) | 0) < 1) return 0;
    emu.memory.writeU16(emu.readArg(3), code);
    return 1;
  };
  user32.register('ToUnicode', 6, toUnicode);
  user32.register('ToUnicodeEx', 7, toUnicode);

  // GetKeyboardLayout(idThread) — return HKL for configured layout
  user32.register('GetKeyboardLayout', 1, () => {
    const layout = getKeyboardLayout(loadSettings().keyboardLayout);
    return layout.hkl;
  });

  // LoadKeyboardLayoutA/W(pwszKLID, Flags) — return current HKL
  user32.register('LoadKeyboardLayoutW', 2, () => {
    const layout = getKeyboardLayout(loadSettings().keyboardLayout);
    return layout.hkl;
  });
  user32.register('LoadKeyboardLayoutA', 2, () => {
    const layout = getKeyboardLayout(loadSettings().keyboardLayout);
    return layout.hkl;
  });

  // ActivateKeyboardLayout(HKL, Flags) — return previous HKL
  user32.register('ActivateKeyboardLayout', 2, () => {
    const layout = getKeyboardLayout(loadSettings().keyboardLayout);
    return layout.hkl;
  });

  // GetKeyboardLayoutList(nBuff, lpList) - returns count of keyboard layouts
  user32.register('GetKeyboardLayoutList', 2, () => {
    const nBuff = emu.readArg(0);
    const lpList = emu.readArg(1);
    const layout = getKeyboardLayout(loadSettings().keyboardLayout);
    if (nBuff > 0 && lpList) {
      emu.memory.writeU32(lpList, layout.hkl);
    }
    return 1; // one layout
  });

  // GetKeyboardType(nTypeFlag): 0=type(4=enhanced), 1=subtype(0), 2=numFuncKeys(12)
  user32.register('GetKeyboardType', 1, () => {
    const nTypeFlag = emu.readArg(0);
    if (nTypeFlag === 0) return 4;   // IBM enhanced (101/102-key)
    if (nTypeFlag === 1) return 0;   // subtype (OEM dependent)
    if (nTypeFlag === 2) return 12;  // number of function keys
    return 0;
  });

  // GetKeyboardLayoutNameW(pwszKLID) → BOOL — writes "00000409" etc
  user32.register('GetKeyboardLayoutNameW', 1, () => {
    const pwszKLID = emu.readArg(0);
    if (pwszKLID) {
      const layout = getKeyboardLayout(loadSettings().keyboardLayout);
      const name = layout.hkl.toString(16).padStart(8, '0');
      for (let i = 0; i < name.length; i++) emu.memory.writeU16(pwszKLID + i * 2, name.charCodeAt(i));
      emu.memory.writeU16(pwszKLID + name.length * 2, 0);
    }
    return 1;
  });
}
