import { invalidate } from '../../update-area';
import type { Emulator } from '../../emulator';
import { decodeMBCS, encodeMBCS, isLeadByte } from '../../memory';
import { readTextA } from '../gdi32/_helpers';
import { formatString, stackArgReader, vaListArgReader } from '../../format';
import type { WindowInfo } from './types';
import { drawText } from './draw-text';

export function registerText(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  // SetWindowTextA
  user32.register('SetWindowTextA', 2, () => {
    const hwnd = emu.readArg(0);
    const textPtr = emu.readArg(1);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (wnd && textPtr) {
      const newTitle = emu.memory.readCString(textPtr);
      if (newTitle !== wnd.title) {
        wnd.title = newTitle;
        if (hwnd === emu.mainWindow) {
          emu.onWindowChange?.(wnd);
        } else if (wnd.parent && wnd.parent === emu.mainWindow) {
          const parentWnd = emu.handles.get<WindowInfo>(wnd.parent);
          if (parentWnd) { invalidate(parentWnd); }
        }
        emu.notifyControlOverlays();
      }
    }
    return 1;
  });

  // SetWindowTextW
  user32.register('SetWindowTextW', 2, () => {
    const hwnd = emu.readArg(0);
    const textPtr = emu.readArg(1);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (wnd && textPtr) {
      const newTitle = emu.memory.readUTF16String(textPtr);
      if (newTitle !== wnd.title) {
        wnd.title = newTitle;
        if (hwnd === emu.mainWindow) {
          emu.onWindowChange?.(wnd);
        } else if (wnd.parent && wnd.parent === emu.mainWindow) {
          const parentWnd = emu.handles.get<WindowInfo>(wnd.parent);
          if (parentWnd) { invalidate(parentWnd); }
        }
        emu.notifyControlOverlays();
      }
    }
    return 1;
  });

  // Helper: look up window title, falling back to process registry for cross-emulator hwnds
  function getWindowTitle(hwnd: number): string | undefined {
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (wnd?.title) return wnd.title;
    if (emu.processRegistry) {
      const entry = emu.processRegistry.getWindowList().find(w => w.hwnd === hwnd);
      if (entry) return entry.title;
    }
    return undefined;
  }

  user32.register('GetWindowTextA', 3, () => {
    const hwnd = emu.readArg(0);
    const bufPtr = emu.readArg(1);
    const bufSize = emu.readArg(2);
    const title = getWindowTitle(hwnd);
    if (!title || bufSize === 0) {
      if (bufSize > 0) emu.memory.writeU8(bufPtr, 0);
      return 0;
    }
    const encoded = encodeMBCS(title);
    const maxBytes = Math.min(encoded.length, bufSize - 1);
    for (let i = 0; i < maxBytes; i++) {
      emu.memory.writeU8(bufPtr + i, encoded[i]);
    }
    emu.memory.writeU8(bufPtr + maxBytes, 0);
    return maxBytes;
  });

  user32.register('GetWindowTextW', 3, () => {
    const hwnd = emu.readArg(0);
    const bufPtr = emu.readArg(1);
    const bufSize = emu.readArg(2);
    const title = getWindowTitle(hwnd);
    if (!title || bufSize === 0) {
      if (bufSize > 0) emu.memory.writeU16(bufPtr, 0);
      return 0;
    }
    const maxChars = Math.min(title.length, bufSize - 1);
    for (let i = 0; i < maxChars; i++) {
      emu.memory.writeU16(bufPtr + i * 2, title.charCodeAt(i));
    }
    emu.memory.writeU16(bufPtr + maxChars * 2, 0);
    return maxChars;
  });

  user32.register('GetWindowTextLengthA', 1, () => {
    const hwnd = emu.readArg(0);
    return encodeMBCS(getWindowTitle(hwnd) ?? '').length;
  });

  user32.register('GetWindowTextLengthW', 1, () => {
    const hwnd = emu.readArg(0);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    return wnd?.title?.length || 0;
  });

  user32.register('wsprintfA', 0, () => {
    const bufPtr = emu.readArg(0);
    const fmtPtr = emu.readArg(1);
    const fmt = emu.memory.readCString(fmtPtr);
    const result = formatString(fmt, stackArgReader(i => emu.readArg(i), 2), emu.memory, false);
    return bufPtr ? emu.memory.writeCString(bufPtr, result) : encodeMBCS(result).length;
  });

  // wvsprintfA — va_list version
  user32.register('wvsprintfA', 3, () => {
    const bufPtr = emu.readArg(0);
    const fmtPtr = emu.readArg(1);
    const vaList = emu.readArg(2);
    const fmt = emu.memory.readCString(fmtPtr);
    const result = formatString(fmt, vaListArgReader(emu.memory, vaList), emu.memory, false);
    return bufPtr ? emu.memory.writeCString(bufPtr, result) : encodeMBCS(result).length;
  });

  // wsprintfW - varargs implementation with width/precision/padding
  user32.register('wsprintfW', 0, () => {
    const bufPtr = emu.readArg(0);
    const fmtPtr = emu.readArg(1);
    const fmt = emu.memory.readUTF16String(fmtPtr);
    const result = formatString(fmt, stackArgReader(i => emu.readArg(i), 2), emu.memory, true);
    emu.memory.writeUTF16String(bufPtr, result);
    return result.length;
  });

  user32.register('wvsprintfW', 3, () => {
    const bufPtr = emu.readArg(0);
    const fmtPtr = emu.readArg(1);
    const vaList = emu.readArg(2);
    const fmt = emu.memory.readUTF16String(fmtPtr);
    const result = formatString(fmt, vaListArgReader(emu.memory, vaList), emu.memory, true);
    emu.memory.writeUTF16String(bufPtr, result);
    return result.length;
  });

  const readA = (ptr: number, count: number) => {
    let length = 0;
    while (length !== count && emu.memory.readU8(ptr + length) !== 0) length++;
    return readTextA(emu, emu.readArg(0), ptr, length);
  };
  const readTextW = (ptr: number, count: number) => {
    if (count === -1) return emu.memory.readUTF16String(ptr);
    let text = '';
    for (let i = 0; i < count; i++) {
      const ch = emu.memory.readU16(ptr + i * 2);
      if (ch === 0) break;
      text += String.fromCharCode(ch);
    }
    return text;
  };
  // The Ex versions add a DRAWTEXTPARAMS pointer (tab size and margins), not used here
  for (const [suffix, read] of [['A', readA], ['W', readTextW]] as const) {
    const handler = () => drawText(emu, emu.readArg(0), read(emu.readArg(1), emu.readArg(2) | 0),
      emu.readArg(3), emu.readArg(4));
    user32.register(`DrawText${suffix}`, 5, handler);
    user32.register(`DrawTextEx${suffix}`, 6, handler);
  }

  /** Length in bytes of the ANSI character at `ptr` */
  const charSize = (ptr: number): number => {
    const first = emu.memory.readU8(ptr);
    return first === 0 ? 0 : isLeadByte(first) && emu.memory.readU8(ptr + 1) !== 0 ? 2 : 1;
  };

  /** CharLower and CharUpper: (character or string), changed in place */
  const changeCase = (from: number, to: number) => (): number => {
    const arg = emu.readArg(0);
    const change = (ch: number): number => (ch >= from && ch < from + 26 ? ch - from + to : ch);
    if (arg < 0x10000) return change(arg);
    for (let ptr = arg, size = charSize(ptr); size; ptr += size, size = charSize(ptr)) {
      if (size === 1) emu.memory.writeU8(ptr, change(emu.memory.readU8(ptr)));
    }
    return arg;
  };
  user32.register('CharLowerA', 1, changeCase(0x41, 0x61));
  user32.register('CharUpperA', 1, changeCase(0x61, 0x41));

  user32.register('CharNextA', 1, () => emu.readArg(0) + charSize(emu.readArg(0)));

  user32.register('CharNextW', 1, () => {
    const ptr = emu.readArg(0);
    return emu.memory.readU16(ptr) !== 0 ? ptr + 2 : ptr;
  });

  user32.register('CharPrevW', 2, () => {
    const lpszStart = emu.readArg(0);
    const lpszCurrent = emu.readArg(1);
    return lpszCurrent > lpszStart ? lpszCurrent - 2 : lpszStart;
  });

  user32.register('CharPrevA', 2, () => {
    const start = emu.readArg(0), current = emu.readArg(1);
    let previous = start;
    for (let ptr = start; ptr < current; ptr += charSize(ptr) || 1) previous = ptr;
    return previous;
  });

  const copyChars = () => { // (source, destination, count)
    emu.memory.copyFrom(emu.readArg(1), emu.memory.slice(emu.readArg(0), emu.readArg(2)).slice());
    return 1;
  };
  user32.register('CharToOemBuffA', 3, copyChars);
  user32.register('OemToCharBuffA', 3, copyChars);

  const copyText = () => { // (source, destination)
    const from = emu.readArg(0), to = emu.readArg(1);
    if (!from || !to) return 0;
    let length = 0;
    while (emu.memory.readU8(from + length)) length++;
    emu.memory.copyFrom(to, emu.memory.slice(from, length + 1).slice());
    return 1;
  };
  user32.register('CharToOemA', 2, copyText);
  user32.register('OemToCharA', 2, copyText);

  user32.register('CharUpperW', 1, () => {
    const p = emu.readArg(0);
    if (p < 0x10000) {
      // Single character: convert to uppercase
      return String.fromCharCode(p).toUpperCase().charCodeAt(0);
    }
    // Pointer to string: uppercase in-place
    for (let i = 0; ; i += 2) {
      const ch = emu.memory.readU16(p + i);
      if (ch === 0) break;
      emu.memory.writeU16(p + i, String.fromCharCode(ch).toUpperCase().charCodeAt(0));
    }
    return p;
  });

  user32.register('CharLowerW', 1, () => {
    const p = emu.readArg(0);
    if (p < 0x10000) {
      return String.fromCharCode(p).toLowerCase().charCodeAt(0);
    }
    for (let i = 0; ; i += 2) {
      const ch = emu.memory.readU16(p + i);
      if (ch === 0) break;
      emu.memory.writeU16(p + i, String.fromCharCode(ch).toLowerCase().charCodeAt(0));
    }
    return p;
  });

  // GetKeyboardLayout is registered in input.ts

  // GetTabbedTextExtentA(hDC, lpString, chCount, nTabPositions, lpnTabStopPositions) → DWORD
  // Return MAKELONG(width, height), stub as 8x8
  user32.register('GetTabbedTextExtentA', 5, () => (8 << 16) | 8);
  user32.register('GetTabbedTextExtentW', 5, () => (8 << 16) | 8);

  // TabbedTextOutW(hDC, x, y, lpString, chCount, nTabPositions, lpnTabStopPositions, nTabOrigin) → LONG
  // Return height, stub as 8
  user32.register('TabbedTextOutW', 8, () => (8 << 16) | 8);

  user32.register('GrayStringW', 9, () => 1);

  // CharUpperBuffW(lpsz, cchLength) → DWORD (number of chars processed)
  user32.register('CharUpperBuffW', 2, () => {
    const lpsz = emu.readArg(0);
    const cchLength = emu.readArg(1);
    for (let i = 0; i < cchLength; i++) {
      const ch = emu.memory.readU16(lpsz + i * 2);
      if (ch >= 0x61 && ch <= 0x7A) emu.memory.writeU16(lpsz + i * 2, ch - 0x20);
    }
    return cchLength;
  });
}
