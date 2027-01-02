import { invalidate, lockUpdate } from '../../update-area';
import { directoryListing } from './directory-listing';
import { WM_SETTEXT } from '../../win32/types';
import { getFrameDC } from '../../frame-dc';
import { readTextA } from '../../win32/gdi32/_helpers';
import { DT_CALCRECT, SYS_COLORS } from '../../win32/types';
import { drawText } from '../../win32/user32/draw-text';
import { workArea } from '../../win32/user32/monitors';
import { systemMetric } from '../../win32/user32/system-metrics';
import { narrowHandle, wideHandle } from '../shared';
import { cursorPosition, movePointerTo, setCursor, showCursor } from '../../win32/user32/cursor';
import type { Emulator, Win16Module } from '../../emulator';
import type { WindowInfo } from '../../win32/user32/types';
import { isLeadByte } from '../../memory';
import type { Win16UserHelpers } from './index';
import { classProc, sendToSystemClass, systemClass } from './system-classes';
import { resolveClassName16 } from './window';
import { emuCompleteThunk16 } from '../../emu-exec16';
import { launchHelpFile } from '../../help-launcher';

// Win16 USER module — Miscellaneous APIs

const SIZEOF_RECT_32 = 16;

export function registerWin16UserMisc(emu: Emulator, user: Win16Module, h: Win16UserHelpers): void {
  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 1: MessageBox(hWnd, lpText_ptr, lpCaption_ptr, uType) — 12 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('MessageBox', 12, () => {
    const [hWnd, lpText, lpCaption, uType] = emu.readPascalArgs16([2, 4, 4, 2]);
    const text = lpText ? emu.memory.readCString(lpText) : '';
    const caption = lpCaption ? emu.memory.readCString(lpCaption) : '';
    // console.log(`[WIN16] MessageBox(0x${hWnd.toString(16)}, "${text}", "${caption}", 0x${uType.toString(16)})`);
    const stackBytes = emu._currentThunkStackBytes;
    emu.waitingForMessage = true;
    emu.showMessageBox(caption, text, uType, result => {
      emu.waitingForMessage = false;
      emuCompleteThunk16(emu, result, stackBytes);
      if (emu.running && !emu.halted) {
        requestAnimationFrame(emu.tick);
      }
    });
    return undefined;
  }, 1);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 5: InitApp(hInstance) — 2 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('InitApp', 2, () => emu.readArg16(0), 5);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 6: PostQuitMessage(exitCode) — 2 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('PostQuitMessage', 2, () => {
    emu.postMessage(0, 0x0012, 0, 0); // WM_QUIT
    return 0;
  }, 6);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 10: SetTimer(hWnd, nIDEvent, uElapse, lpTimerFunc_segptr) — 10 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('SetTimer', 10, () => {
    const [hWnd, nIDEvent, uElapse, lpTimerFunc] = emu.readPascalArgs16([2, 2, 2, 4]);
    // console.log(`[WIN16] SetTimer hwnd=0x${hWnd.toString(16)} id=${nIDEvent} elapse=${uElapse} timerFunc=0x${lpTimerFunc.toString(16)}`);
    // Clear existing timer with same ID
    emu.clearWin32Timer(hWnd, nIDEvent);
    const jsTimer = setInterval(() => {
      emu.postMessage(hWnd, 0x0113, nIDEvent, lpTimerFunc);
    }, uElapse);
    emu.setWin32Timer(hWnd, nIDEvent, jsTimer);
    return 1;
  }, 10);

  // Ordinal 12: KillTimer(hWnd, nIDEvent) — 4 bytes
  user.register('KillTimer', 4, () => {
    const [hWnd, nIDEvent] = emu.readPascalArgs16([2, 2]);
    emu.clearWin32Timer(hWnd, nIDEvent);
    return 1;
  }, 12);

  // Ordinal 13: GetTickCount() — 0 bytes
  user.register('GetTickCount', 0, () => Date.now() & 0xFFFFFFFF, 13);

  // Ordinal 15: GetCurrentTime() — 0 bytes
  user.register('GetCurrentTime', 0, () => Date.now() & 0xFFFFFFFF, 15);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 18: SetCapture(hWnd) — 2 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('SetCapture', 2, () => {
    const hWnd = emu.readArg16(0);
    const before = emu.capturedWindow;
    emu.capturedWindow = hWnd;
    return before;
  }, 18);

  // Ordinal 19: ReleaseCapture() — 0 bytes
  user.register('ReleaseCapture', 0, () => { emu.capturedWindow = 0; return 0; }, 19);

  // Ordinal 22: SetFocus(hWnd) — 2 bytes
  user.register('SetFocus', 2, () => {
    const hWnd = emu.readArg16(0);
    const prev = emu.focusedWindow;
    emu.focusedWindow = hWnd;
    return prev;
  }, 22);

  // Ordinal 28: ClientToScreen(hWnd, lpPoint_ptr) — 6 bytes
  user.register('ClientToScreen', 6, () => {
    const [hWnd, lpPoint] = emu.readPascalArgs16([2, 4]);
    if (lpPoint) {
      const origin = h.clientOrigin(hWnd);
      const px = emu.memory.readI16(lpPoint);
      const py = emu.memory.readI16(lpPoint + 2);
      emu.memory.writeU16(lpPoint, (px + origin.x) & 0xFFFF);
      emu.memory.writeU16(lpPoint + 2, (py + origin.y) & 0xFFFF);
    }
    return 1;
  }, 28);

  // Ordinal 29: ScreenToClient(hWnd, lpPoint_ptr) — 6 bytes
  user.register('ScreenToClient', 6, () => {
    const [hWnd, lpPoint] = emu.readPascalArgs16([2, 4]);
    if (lpPoint) {
      const origin = h.clientOrigin(hWnd);
      const px = emu.memory.readI16(lpPoint);
      const py = emu.memory.readI16(lpPoint + 2);
      emu.memory.writeU16(lpPoint, (px - origin.x) & 0xFFFF);
      emu.memory.writeU16(lpPoint + 2, (py - origin.y) & 0xFFFF);
    }
    return 1;
  }, 29);


  // Ordinal 69: SetCursor(hCursor) — 2 bytes
  user.register('SetCursor', 2, () => setCursor(emu, emu.readArg16(0)), 69);

  // Ordinal 70: SetCursorPos(x, y) — 4 bytes
  user.register('SetCursorPos', 4, () => {
    const [x, y] = emu.readPascalArgs16([2, 2]);
    movePointerTo(emu, x << 16 >> 16, y << 16 >> 16, cursorPosition(emu, h.clientOrigin));
    return 0;
  }, 70);

  // Ordinal 71: ShowCursor(bShow) — 2 bytes
  user.register('ShowCursor', 2, () => showCursor(emu, emu.readArg16(0) !== 0) & 0xFFFF, 71);

  // Ordinal 101: SendDlgItemMessage(hDlg, nIDDlgItem, wMsg, wParam, lParam) — 12 bytes (2+2+2+2+4)
  user.register('SendDlgItemMessage', 12, () => {
    const [hDlg, nIDDlgItem, wMsg, wParam, lParam] = emu.readPascalArgs16([2, 2, 2, 2, 4]);
    const dlgWnd = emu.handles.get<WindowInfo>(hDlg);
    let childHwnd = dlgWnd?.children?.get(nIDDlgItem) ?? 0;
    // Fallback: search childList by controlId
    if (!childHwnd && dlgWnd?.childList) {
      for (const ch of dlgWnd.childList) {
        const cw = emu.handles.get<WindowInfo>(ch);
        if (cw?.controlId === nIDDlgItem) { childHwnd = ch; break; }
      }
    }
    if (!childHwnd) {
      return 0;
    }
    const child = emu.handles.get<WindowInfo>(childHwnd);
    if (!child) return 0;

    // Forward to child's wndProc if it has one
    if (child.wndProc) {
      return emu.tailCallWndProc16(child.wndProc, childHwnd, wMsg, wParam, lParam);
    }

    return sendToSystemClass(emu, childHwnd, child, wMsg, wParam, lParam) ?? 0;
  }, 101);

  // Ordinal 104: MessageBeep(uType) — 2 bytes
  user.register('MessageBeep', 2, () => 1, 104);


  // Ordinal 171: WinHelp(hWndMain, lpszHelp_ptr, uCommand, dwData_long) — 12 bytes (2+4+2+4)
  user.register('WinHelp', 12, () => {
    const HELP_QUIT = 0x0002;
    const [_hWndMain, lpszHelpRaw, uCommand, _dwData] = emu.readPascalArgs16([2, 4, 2, 4]);
    if (uCommand === HELP_QUIT) return 1;
    const linear = lpszHelpRaw ? emu.resolveFarPtr(lpszHelpRaw) : 0;
    const fileName = linear ? emu.memory.readCString(linear) : '';
    if (fileName) launchHelpFile(emu, fileName);
    return 1;
  }, 171);


  user.register('GetSystemMetrics', 2, () => systemMetric(emu, emu.readArg16(0), true), 179);
  user.register('GetSysColor', 2, () => SYS_COLORS[emu.readArg16(0)] ?? 0, 180);
  user.register('SelectPalette', 6, () => narrowHandle(emu.callApi('GDI32.DLL:SelectPalette', ...emu.readPascalArgs16([2, 2, 2]).map(wideHandle))), 282);
  user.register('RealizePalette', 2, () => emu.callApi('GDI32.DLL:RealizePalette', emu.readArg16(0)), 283);

  const rect32 = emu.allocHeap(SIZEOF_RECT_32);
  user.register('DrawText', 14, () => { // (hdc, text, length, rectangle, format)
    const [hdc, text, length, rect, format] = emu.readPascalArgs16([2, 4, 2, 4, 2]);
    if (!text || !rect) return 0;
    Object.values(h.readRect(rect)).forEach((value, i) => emu.memory.writeU32(rect32 + i * 4, value >>> 0));
    const height = drawText(emu, hdc, length === 0xFFFF ? emu.memory.readCString(text) : readTextA(emu, hdc, text, length), rect32, format);
    if (format & DT_CALCRECT) {
      const [left, top, right, bottom] = [0, 4, 8, 12].map(offset => emu.memory.readI32(rect32 + offset));
      h.writeRect(rect, left, top, right, bottom);
    }
    return height;
  }, 85);

  // Ordinal 181: SetSysColors(cElements, lpSysColor_ptr, lpColorValues_ptr) — 10 bytes (2+4+4)
  user.register('SetSysColors', 10, () => 1, 181);





  // Ordinal 234: UnhookWindowsHook — 6 bytes
  user.register('UnhookWindowsHook', 6, () => 0, 234);

  // Ordinal 235: DefHookProc — 12 bytes
  user.register('DefHookProc', 12, () => 0, 235);

  // Ordinal 236: GetCapture() — 0 bytes
  user.register('GetCapture', 0, () => emu.capturedWindow, 236);

  // Ordinal 277: GetDlgCtrlID(hWnd) — 2 bytes
  user.register('GetDlgCtrlID', 2, () => {
    const hWnd = emu.readPascalArgs16([2])[0];
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    return wnd?.controlId ?? 0;
  }, 277);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 278: GetDesktopHwnd() — 0 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('GetDesktopHwnd', 0, () => 0, 278);



  // Ordinal 291: SetWindowsHookEx(nFilterType, pfnFilterProc, hInstance, wThreadID) — 10 bytes
  user.register('SetWindowsHookEx', 10, () => {
    const [nFilterType, pfnFilterProc, _hInstance, _wThreadID] = emu.readPascalArgs16([2, 4, 2, 2]);
    const WH_CBT = 5;
    if (nFilterType === WH_CBT && pfnFilterProc) {
      emu.cbtHooks.push({ lpfn: pfnFilterProc, hMod: 0 });
    }
    return emu.handles.alloc('hook', { idHook: nFilterType, lpfn: pfnFilterProc });
  }, 291);

  // Ordinal 292: UnhookWindowsHookEx(hHook) — 4 bytes
  user.register('UnhookWindowsHookEx', 4, () => {
    const hHook = emu.readArg16DWord(0);
    const hook = emu.handles.get<{ lpfn: number }>(hHook);
    if (!hook) return 0;
    const index = emu.cbtHooks.findIndex(c => c.lpfn === hook.lpfn);
    if (index >= 0) emu.cbtHooks.splice(index, 1);
    emu.handles.free(hHook);
    return 1;
  }, 292);

  // Ordinal 293: CallNextHookEx — 12 bytes
  user.register('CallNextHookEx', 12, () => 0, 293);

  // Ordinal 404: GetClassInfo(hInstance, className, lpWndClass) — 10 bytes (2+4+4)
  user.register('GetClassInfo', 10, () => {
    const args = emu.readPascalArgs16([2, 4, 4]);
    const hInstance = args[0];
    const classNameRaw = args[1];
    const classNamePtr = emu.resolveFarPtr(classNameRaw);
    const lpWndClass = emu.resolveFarPtr(args[2]);
    const className = resolveClassName16(emu, classNameRaw, classNamePtr), upperName = className.toUpperCase();
    const cls = emu.windowClasses.get(upperName) ?? systemClass(upperName);
    // console.log(`[WIN16] GetClassInfo("${className}") → ${cls ? 'found' : 'not found'}`);
    if (cls && lpWndClass) {
      // Write WNDCLASS16 struct: style(2), wndProc(4), cbClsExtra(2), cbWndExtra(2),
      // hInstance(2), hIcon(2), hCursor(2), hbrBackground(2), lpszMenuName(4), lpszClassName(4)
      emu.memory.writeU16(lpWndClass, cls.style || 0);
      h.describedClasses.set(lpWndClass, cls.baseClassName ?? (systemClass(upperName) && upperName));
      emu.memory.writeU32(lpWndClass + 2, classProc(cls));
      emu.memory.writeU16(lpWndClass + 6, cls.cbClsExtra || 0);
      emu.memory.writeU16(lpWndClass + 8, cls.cbWndExtra || 0);
      emu.memory.writeU16(lpWndClass + 10, cls.hInstance || hInstance);
      emu.memory.writeU16(lpWndClass + 12, cls.hIcon || 0);
      emu.memory.writeU16(lpWndClass + 14, cls.hCursor || 0);
      emu.memory.writeU16(lpWndClass + 16, cls.hbrBackground || 0);
      emu.memory.writeU32(lpWndClass + 18, 0); // lpszMenuName
      emu.memory.writeU32(lpWndClass + 22, 0); // lpszClassName
      return 1;
    }
    return cls ? 1 : 0;
  }, 404);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 420: _wsprintf(lpOutput, lpFormat, ...) — varargs cdecl (stackBytes=0)
  // Win16 wsprintf: args on stack are 16-bit words unless %l prefix → 32-bit
  // %s → far pointer (32-bit), %d → 16-bit word, %ld → 32-bit long
  // ───────────────────────────────────────────────────────────────────────────
  user.register('_wsprintf', 0, () => {
    // Stack: [retaddr 4] [lpOutput 4] [lpFormat 4] [varargs...]
    const lpOutput = emu.resolveFarPtr(emu.readArg16DWord(0));
    const lpFormat = emu.resolveFarPtr(emu.readArg16DWord(4));
    const fmt = emu.memory.readCString(lpFormat);

    // Parse format string and read 16-bit varargs
    let argOff = 8; // byte offset on stack after lpOutput + lpFormat
    let result = '';
    let fi = 0;
    while (fi < fmt.length) {
      if (fmt[fi] !== '%' || fi + 1 >= fmt.length) {
        result += fmt[fi++];
        continue;
      }
      fi++; // skip '%'

      // Flags
      let flagMinus = false, flagPlus = false, flagZero = false, flagSpace = false, flagHash = false;
      for (;;) {
        const ch = fmt[fi];
        if (ch === '-') flagMinus = true;
        else if (ch === '+') flagPlus = true;
        else if (ch === '0') flagZero = true;
        else if (ch === ' ') flagSpace = true;
        else if (ch === '#') flagHash = true;
        else break;
        fi++;
      }

      // Width
      let width = 0;
      if (fmt[fi] === '*') {
        width = emu.readArg16(argOff); argOff += 2;
        fi++;
      } else {
        while (fi < fmt.length && fmt[fi] >= '0' && fmt[fi] <= '9') {
          width = width * 10 + (fmt.charCodeAt(fi) - 48);
          fi++;
        }
      }

      // Precision
      let precision = -1;
      if (fi < fmt.length && fmt[fi] === '.') {
        fi++; precision = 0;
        if (fmt[fi] === '*') {
          precision = emu.readArg16(argOff); argOff += 2;
          fi++;
        } else {
          while (fi < fmt.length && fmt[fi] >= '0' && fmt[fi] <= '9') {
            precision = precision * 10 + (fmt.charCodeAt(fi) - 48);
            fi++;
          }
        }
      }

      // Length modifier
      let isLong = false;
      if (fi < fmt.length && fmt[fi] === 'l') { isLong = true; fi++; }
      else if (fi < fmt.length && fmt[fi] === 'h') { fi++; }

      if (fi >= fmt.length) break;
      const spec = fmt[fi++];

      if (spec === '%') { result += '%'; continue; }

      let val = '';
      let isNeg = false;

      const read16 = (): number => { const v = emu.readArg16(argOff); argOff += 2; return v; };
      const read32 = (): number => { const v = emu.readArg16DWord(argOff); argOff += 4; return v; };

      switch (spec) {
        case 'd': case 'i': {
          if (isLong) {
            const n = read32() | 0;
            isNeg = n < 0;
            val = Math.abs(n).toString();
          } else {
            const n = (read16() << 16) >> 16; // sign-extend 16-bit
            isNeg = n < 0;
            val = Math.abs(n).toString();
          }
          break;
        }
        case 'u': {
          val = (isLong ? read32() >>> 0 : read16()).toString();
          break;
        }
        case 'x': case 'X': {
          const n = isLong ? read32() >>> 0 : read16();
          val = n.toString(16);
          if (spec === 'X') val = val.toUpperCase();
          if (flagHash && n !== 0) val = (spec === 'X' ? '0X' : '0x') + val;
          break;
        }
        case 'o': {
          const n = isLong ? read32() >>> 0 : read16();
          val = n.toString(8);
          if (flagHash && val[0] !== '0') val = '0' + val;
          break;
        }
        case 's': {
          const ptr = emu.resolveFarPtr(read32()); // far pointer (32-bit)
          val = ptr ? emu.memory.readCString(ptr) : '(null)';
          if (precision >= 0 && val.length > precision) val = val.slice(0, precision);
          break;
        }
        case 'c': {
          val = String.fromCharCode(read16() & 0xFF);
          break;
        }
        default:
          result += '%' + spec;
          continue;
      }

      // Numeric precision
      if (precision >= 0 && 'diouxX'.includes(spec)) {
        let prefix = '';
        if (flagHash && (spec === 'x' || spec === 'X') && val.startsWith('0')) {
          prefix = val.slice(0, 2); val = val.slice(2);
        }
        val = val.padStart(precision, '0');
        val = prefix + val;
        flagZero = false;
      }

      // Sign
      let sign = '';
      if (spec === 'd' || spec === 'i') {
        if (isNeg) sign = '-';
        else if (flagPlus) sign = '+';
        else if (flagSpace) sign = ' ';
      }

      // Width padding
      const totalLen = sign.length + val.length;
      if (width > totalLen) {
        const padLen = width - totalLen;
        if (flagMinus) result += sign + val + ' '.repeat(padLen);
        else if (flagZero) result += sign + '0'.repeat(padLen) + val;
        else result += ' '.repeat(padLen) + sign + val;
      } else {
        result += sign + val;
      }
    }

    // Write result to lpOutput
    emu.memory.writeCString(lpOutput, result);
    // console.log(`[WIN16] wsprintf → "${result}"`);
    return result.length;
  }, 420);

  // ───────────────────────────────────────────────────────────────────────────
  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 421: wvsprintf(lpOutput, lpFormat, lpArgList) — 12 bytes
  // Like wsprintf but takes a far pointer to the varargs instead of inline args
  // ───────────────────────────────────────────────────────────────────────────
  user.register('wvsprintf', 12, () => {
    const [lpOutputFar, lpFormatFar, lpArgListFar] = emu.readPascalArgs16([4, 4, 4]);
    const lpOutput = emu.resolveFarPtr(lpOutputFar);
    const lpFormat = emu.resolveFarPtr(lpFormatFar);
    const argBase = emu.resolveFarPtr(lpArgListFar);
    const fmt = emu.memory.readCString(lpFormat);

    let argOff = 0;
    let result = '';
    let fi = 0;

    const read16 = (): number => { const v = emu.memory.readU16(argBase + argOff); argOff += 2; return v; };
    const read32 = (): number => { const v = emu.memory.readU16(argBase + argOff) | (emu.memory.readU16(argBase + argOff + 2) << 16); argOff += 4; return v; };

    while (fi < fmt.length) {
      if (fmt[fi] !== '%' || fi + 1 >= fmt.length) { result += fmt[fi++]; continue; }
      fi++;

      let flagMinus = false, flagZero = false, flagPlus = false, flagSpace = false, flagHash = false;
      for (;;) {
        const ch = fmt[fi];
        if (ch === '-') flagMinus = true;
        else if (ch === '+') flagPlus = true;
        else if (ch === '0') flagZero = true;
        else if (ch === ' ') flagSpace = true;
        else if (ch === '#') flagHash = true;
        else break;
        fi++;
      }

      let width = 0;
      while (fi < fmt.length && fmt[fi] >= '0' && fmt[fi] <= '9') {
        width = width * 10 + (fmt.charCodeAt(fi) - 48); fi++;
      }

      let precision = -1;
      if (fi < fmt.length && fmt[fi] === '.') {
        fi++; precision = 0;
        while (fi < fmt.length && fmt[fi] >= '0' && fmt[fi] <= '9') {
          precision = precision * 10 + (fmt.charCodeAt(fi) - 48); fi++;
        }
      }

      let isLong = false;
      if (fi < fmt.length && fmt[fi] === 'l') { isLong = true; fi++; }
      else if (fi < fmt.length && fmt[fi] === 'h') { fi++; }

      if (fi >= fmt.length) break;
      const spec = fmt[fi++];
      if (spec === '%') { result += '%'; continue; }

      let val = '', isNeg = false;
      switch (spec) {
        case 'd': case 'i': {
          if (isLong) { const n = read32() | 0; isNeg = n < 0; val = Math.abs(n).toString(); }
          else { const n = (read16() << 16) >> 16; isNeg = n < 0; val = Math.abs(n).toString(); }
          break;
        }
        case 'u': val = (isLong ? read32() >>> 0 : read16()).toString(); break;
        case 'x': case 'X': {
          const n = isLong ? read32() >>> 0 : read16();
          val = n.toString(16); if (spec === 'X') val = val.toUpperCase();
          if (flagHash && n !== 0) val = (spec === 'X' ? '0X' : '0x') + val;
          break;
        }
        case 's': {
          const ptr = emu.resolveFarPtr(read32());
          val = ptr ? emu.memory.readCString(ptr) : '(null)';
          if (precision >= 0 && val.length > precision) val = val.slice(0, precision);
          break;
        }
        case 'c': val = String.fromCharCode(read16() & 0xFF); break;
        default: result += '%' + spec; continue;
      }

      let sign = '';
      if ((spec === 'd' || spec === 'i') && isNeg) sign = '-';
      else if ((spec === 'd' || spec === 'i') && flagPlus) sign = '+';
      else if ((spec === 'd' || spec === 'i') && flagSpace) sign = ' ';

      const totalLen = sign.length + val.length;
      if (width > totalLen) {
        const padLen = width - totalLen;
        if (flagMinus) result += sign + val + ' '.repeat(padLen);
        else if (flagZero) result += sign + '0'.repeat(padLen) + val;
        else result += ' '.repeat(padLen) + sign + val;
      } else {
        result += sign + val;
      }
    }

    emu.memory.writeCString(lpOutput, result);
    // console.log(`[WIN16] wvsprintf → "${result}"`);
    return result.length;
  }, 421);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 430: lstrcmp(s1, s2) — 8 bytes (4+4)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('lstrcmp', 8, () => {
    const [s1, s2] = emu.readPascalArgs16([4, 4]);
    if (!s1 || !s2) return 0;
    let i = 0;
    while (true) {
      const c1 = emu.memory.readU8(s1 + i);
      const c2 = emu.memory.readU8(s2 + i);
      if (c1 !== c2) return c1 < c2 ? -1 : 1;
      if (c1 === 0) return 0;
      i++;
    }
  }, 430);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 431: AnsiUpper(lpStr) — 4 bytes
  // ───────────────────────────────────────────────────────────────────────────
  /** Moves the 26 letters from `first` by `offset`; the second byte of a character may look like one */
  const changeCase = (at: number, length: number, first: number, offset: number): void => {
    for (let i = 0; i < length; i++) {
      const byte = emu.memory.readU8(at + i);
      if (isLeadByte(byte)) i++;
      else if (byte >= first && byte < first + 26) emu.memory.writeU8(at + i, byte + offset);
    }
  };
  user.register('AnsiUpper', 4, () => {
    const lpStr = emu.readArg16DWord(0);
    if ((lpStr & 0xFFFF0000) === 0) {
      const ch = lpStr & 0xFF;
      return (ch >= 0x61 && ch <= 0x7A) ? ch - 0x20 : ch;
    }
    changeCase(lpStr, emu.memory.cStringLength(lpStr), 0x61, -0x20);
    return lpStr;
  }, 431);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 471: lstrcmpi(s1, s2) — 8 bytes (4+4)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('lstrcmpi', 8, () => {
    const [s1Raw, s2Raw] = emu.readPascalArgs16([4, 4]);
    const s1 = emu.resolveFarPtr(s1Raw);
    const s2 = emu.resolveFarPtr(s2Raw);
    if (!s1 || !s2) return 0;
    let i = 0;
    while (true) {
      let c1 = emu.memory.readU8(s1 + i);
      let c2 = emu.memory.readU8(s2 + i);
      if (c1 >= 0x61 && c1 <= 0x7A) c1 -= 0x20;
      if (c2 >= 0x61 && c2 <= 0x7A) c2 -= 0x20;
      if (c1 !== c2) return c1 < c2 ? -1 : 1;
      if (c1 === 0) return 0;
      i++;
    }
  }, 471);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 472: AnsiNext(lpCurrentChar) — 4 bytes (segptr)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('AnsiNext', 4, () => {
    const raw = emu.readPascalArgs16([4])[0];
    if (!raw) return 0;
    const linear = emu.resolveFarPtr(raw);
    // Advance past current char; if NUL, stay at NUL
    if (emu.memory.readU8(linear) === 0) return raw;
    const size = isLeadByte(emu.memory.readU8(linear)) && emu.memory.readU8(linear + 1) ? 2 : 1;
    // Increment offset portion of seg:off
    return ((raw & 0xFFFF0000) | ((raw + size) & 0xFFFF)) >>> 0;
  }, 472);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 473: AnsiPrev(lpStart, lpCurrent) — 8 bytes (4+4)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('AnsiPrev', 8, () => {
    const [lpStart, lpCurrent] = emu.readPascalArgs16([4, 4]);
    if (!lpStart || !lpCurrent || lpCurrent <= lpStart) return lpStart;
    // Characters can only be told apart from the start
    const start = emu.resolveFarPtr(lpStart), end = start + lpCurrent - lpStart;
    let previous = start;
    for (let at = start; at < end; at += isLeadByte(emu.memory.readU8(at)) ? 2 : 1) previous = at;
    return (lpStart + previous - start) >>> 0;
  }, 473);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 483: SystemParametersInfo(uAction, uParam, lpvParam, fuWinIni) — 10 bytes (2+2+4+2)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('SystemParametersInfo', 10, () => {
    const [uAction, _uParam, lpvParam] = emu.readPascalArgs16([2, 2, 4, 2]);
    // SPI_GETWORKAREA = 48
    if (uAction === 48 && lpvParam) {
      h.writeRect(lpvParam, ...workArea(emu));
    }
    return 1;
  }, 483);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 145: RegisterClipboardFormat(lpFormatName: ptr) → UINT
  // Returns an atom value ≥ 0xC000 for the named clipboard format.
  // ───────────────────────────────────────────────────────────────────────────
  const clipboardFormatMap = new Map<string, number>();
  let nextClipboardAtom = 0xC000;
  user.register('RegisterClipboardFormat', 4, () => {
    const [lpFormatName] = emu.readPascalArgs16([4]);
    const name = lpFormatName ? emu.memory.readCString(lpFormatName) : '';
    if (!name) return 0;
    const key = name.toUpperCase();
    if (!clipboardFormatMap.has(key)) clipboardFormatMap.set(key, nextClipboardAtom++);
    return clipboardFormatMap.get(key)!;
  }, 145);

  // Ordinal 17: GetCursorPos(lpPoint) — 4 bytes (ptr)
  user.register('GetCursorPos', 4, () => {
    const lpPoint = emu.readArg16DWord(0);
    if (lpPoint) {
      const { x, y } = cursorPosition(emu, h.clientOrigin);
      emu.memory.writeU16(lpPoint, x & 0xFFFF);
      emu.memory.writeU16(lpPoint + 2, y & 0xFFFF);
    }
    return 1;
  }, 17);

  // Ordinal 21: GetDoubleClickTime() — 0 bytes
  user.register('GetDoubleClickTime', 0, () => 500, 21);

  // Ordinal 23: GetFocus() — 0 bytes
  user.register('GetFocus', 0, () => emu.focusedWindow || 0, 23);

  // Ordinal 30: WindowFromPoint(pt) — 4 bytes (long = POINT packed as y:x)
  user.register('WindowFromPoint', 4, () => {
    const pt = emu.readArg16DWord(0);
    const main = h.clientOrigin(emu.mainWindow);
    return emu.windowFromPoint((pt << 16 >> 16) - main.x, (pt >> 16) - main.y).hwnd;
  }, 30);


  // Ordinal 37: SetWindowText(hWnd, lpString) — 6 bytes (2+4)
  user.register('SetWindowText', 6, () => {
    const [hWnd, lpStringRaw] = emu.readPascalArgs16([2, 4]);
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    // The text goes to the window as a message, so that a program can do something else with it
    if (wnd?.wndProc && !wnd.dlgProc) return emu.tailCallWndProc16(wnd.wndProc, hWnd, WM_SETTEXT, 0, lpStringRaw);
    if (wnd) sendToSystemClass(emu, hWnd, wnd, WM_SETTEXT, 0, lpStringRaw);
    return 0;
  }, 37);

  // Ordinal 36: GetWindowText(hWnd, lpString, nMaxCount) — 8 bytes (2+4+2)
  user.register('GetWindowText', 8, () => {
    const [hWnd, lpString, nMaxCount] = emu.readPascalArgs16([2, 4, 2]);
    const win = emu.handles.get<WindowInfo>(hWnd);
    const title = win?.title || '';
    return emu.memory.writeAnsi(lpString, title, nMaxCount);
  }, 36);

  // Ordinal 60: GetActiveWindow() — 0 bytes
  user.register('GetActiveWindow', 0, () => emu.mainWindow || 0, 60);

  // Ordinal 75: IsRectEmpty(lpRect) — 4 bytes (ptr)
  user.register('IsRectEmpty', 4, () => {
    const lpRect = emu.readArg16DWord(0);
    if (!lpRect) return 1;
    const l = emu.memory.readI16(lpRect);
    const t = emu.memory.readI16(lpRect + 2);
    const r = emu.memory.readI16(lpRect + 4);
    const b = emu.memory.readI16(lpRect + 6);
    return (l >= r || t >= b) ? 1 : 0;
  }, 75);


  // Ordinal 121: SetWindowsHook(nFilterType, pfnFilterProc) — 6 bytes (2+4)
  user.register('SetWindowsHook', 6, () => 0, 121);

  // Ordinal 122: CallWindowProc(lpPrevWndFunc, hWnd, Msg, wParam, lParam) — 14 bytes (4+2+2+2+4)
  user.register('CallWindowProc', 14, () => {
    const [lpPrevWndFunc, hWnd, msg, wParam, lParam] = emu.readPascalArgs16([4, 2, 2, 2, 4]);
    const resolved = emu.resolveFarPtr(lpPrevWndFunc);
    // console.log(`[WIN16] CallWindowProc(0x${lpPrevWndFunc.toString(16)}→0x${resolved.toString(16)}, hwnd=0x${hWnd.toString(16)}, msg=0x${msg.toString(16)}, wP=0x${wParam.toString(16)}, lP=0x${lParam.toString(16)})`);
    if (resolved) {
      return emu.tailCallWndProc16(resolved, hWnd, msg, wParam, lParam);
    }
    return 0;
  }, 122);

  // Ordinal 137: OpenClipboard(hWnd) — 2 bytes
  user.register('OpenClipboard', 2, () => 1, 137);

  // Ordinal 138: CloseClipboard() — 0 bytes
  user.register('CloseClipboard', 0, () => 1, 138);

  // Ordinal 139: EmptyClipboard() — 0 bytes
  user.register('EmptyClipboard', 0, () => 1, 139);

  // Ordinal 141: SetClipboardData(uFormat, hMem) — 4 bytes
  user.register('SetClipboardData', 4, () => emu.readArg16(0), 141); // return handle

  // Ordinal 193: IsClipboardFormatAvailable(uFormat) — 2 bytes
  user.register('IsClipboardFormatAvailable', 2, () => 0, 193);

  // Ordinal 142: GetClipboardData(uFormat) — 2 bytes
  user.register('GetClipboardData', 2, () => 0, 142);












  // Ordinal 224: GetWindowTask(hWnd) — 2 bytes
  user.register('GetWindowTask', 2, () => 1, 224); // return a pseudo task handle






  // Ordinal 432: AnsiLower(lpStr) — 4 bytes (segstr)
  user.register('AnsiLower', 4, () => {
    const lpStr = emu.readArg16DWord(0);
    if ((lpStr & 0xFFFF0000) === 0) {
      const ch = lpStr & 0xFF;
      return (ch >= 0x41 && ch <= 0x5A) ? ch + 0x20 : ch;
    }
    changeCase(lpStr, emu.memory.cStringLength(lpStr), 0x41, 0x20);
    return lpStr;
  }, 432);

  // Ordinal 433: IsCharAlpha(ch) — 2 bytes
  user.register('IsCharAlpha', 2, () => {
    const ch = emu.readArg16(0) & 0xFF;
    return ((ch >= 0x41 && ch <= 0x5A) || (ch >= 0x61 && ch <= 0x7A)) ? 1 : 0;
  }, 433);

  // Ordinal 434: IsCharAlphaNumeric(ch) — 2 bytes
  user.register('IsCharAlphaNumeric', 2, () => {
    const ch = emu.readArg16(0) & 0xFF;
    return ((ch >= 0x30 && ch <= 0x39) || (ch >= 0x41 && ch <= 0x5A) || (ch >= 0x61 && ch <= 0x7A)) ? 1 : 0;
  }, 434);

  // Ordinal 437: AnsiUpperBuff(lpStr, uLength) — 6 bytes (4+2)
  user.register('AnsiUpperBuff', 6, () => {
    const [lpStr, uLength] = emu.readPascalArgs16([4, 2]);
    if (lpStr) {
      changeCase(lpStr, uLength, 0x61, -0x20);
    }
    return uLength;
  }, 437);

  // Ordinal 438: AnsiLowerBuff(lpStr, uLength) — 6 bytes (4+2)
  user.register('AnsiLowerBuff', 6, () => {
    const [lpStr, uLength] = emu.readPascalArgs16([4, 2]);
    if (lpStr) {
      changeCase(lpStr, uLength, 0x41, 0x20);
    }
    return uLength;
  }, 438);

  // Ordinal 445: DefFrameProc(hWnd, hWndMDIClient, uMsg, wParam, lParam) — 12 bytes (2+2+2+2+4)
  user.register('DefFrameProc', 12, () => {
    const [hWnd, _hWndMDIClient, uMsg, wParam, lParam] = emu.readPascalArgs16([2, 2, 2, 2, 4]);
    const WM_PAINT = 0x000F;
    const WM_ERASEBKGND = 0x0014;
    const WM_SIZE = 0x0005;
    const WM_SYSCOMMAND = 0x0112;
    const WM_CLOSE = 0x0010;
    const SC_CLOSE = 0xF060;
    if (uMsg === WM_PAINT) {
      // Validate the paint region by calling BeginPaint/EndPaint
      // This triggers renderChildControls for the main window
      const hdc = emu.beginPaint(hWnd || emu.mainWindow);
      emu.endPaint(hWnd || emu.mainWindow, hdc);
      emu.notifyControlOverlays();
      return 0;
    }
    if (uMsg === WM_ERASEBKGND) return 1; // pretend we erased
    if (uMsg === WM_SYSCOMMAND && (wParam & 0xFFF0) === SC_CLOSE) {
      // SC_CLOSE → send WM_CLOSE to the window
      emu.postMessage(hWnd || emu.mainWindow, WM_CLOSE, 0, 0);
      return 0;
    }
    if (uMsg === WM_CLOSE) {
      // Default: destroy the window and post WM_QUIT
      emu.postMessage(0, 0x0012, 0, 0); // WM_QUIT
      return 0;
    }
    if (uMsg === WM_SIZE) {
      // Forward WM_SIZE to MDICLIENT if present.
      // Use postMessage instead of callWndProc16 to avoid stack corruption:
      // DefFrameProc runs inside x86 code (via thunk), and a nested callWndProc16
      // can yield in the browser, leaving uncleaned stack data that causes WILD EIP.
      if (_hWndMDIClient) {
        const mdiWnd = emu.handles.get<WindowInfo>(_hWndMDIClient);
        if (mdiWnd) {
          mdiWnd.width = lParam & 0xFFFF;
          mdiWnd.height = (lParam >>> 16) & 0xFFFF;
          emu.postMessage(_hWndMDIClient, WM_SIZE, wParam, lParam);
        }
      }
      return 0;
    }
    return 0;
  }, 445);

  // Ordinal 447: DefMDIChildProc(hWnd, uMsg, wParam, lParam) — 10 bytes (2+2+2+4)
  user.register('DefMDIChildProc', 10, () => {
    const [hWnd, uMsg, wParam] = emu.readPascalArgs16([2, 2, 2, 4]);
    const WM_PAINT = 0x000F;
    const WM_ERASEBKGND = 0x0014;
    const WM_SYSCOMMAND = 0x0112;
    const WM_CLOSE = 0x0010;
    const SC_CLOSE = 0xF060;
    if (uMsg === WM_PAINT) {
      // Validate paint region
      const hdc = emu.beginPaint(hWnd);
      emu.endPaint(hWnd, hdc);
      return 0;
    }
    if (uMsg === WM_ERASEBKGND) return 1;
    if (uMsg === WM_SYSCOMMAND && (wParam & 0xFFF0) === SC_CLOSE) {
      emu.postMessage(hWnd, WM_CLOSE, 0, 0);
      return 0;
    }
    if (uMsg === WM_CLOSE) {
      // Destroy the MDI child window
      const wnd = emu.handles.get<WindowInfo>(hWnd);
      if (wnd && wnd.wndProc) {
        emu.callWndProc16(wnd.wndProc, hWnd, 0x0002 /* WM_DESTROY */, 0, 0);
        emu.callWndProc16(wnd.wndProc, hWnd, 0x0082 /* WM_NCDESTROY */, 0, 0);
      }
      // Remove from parent's childList
      if (wnd && wnd.parent) {
        const parentWnd = emu.handles.get<WindowInfo>(wnd.parent);
        if (parentWnd?.childList) {
          const idx = parentWnd.childList.indexOf(hWnd);
          if (idx >= 0) parentWnd.childList.splice(idx, 1);
        }
      }
      emu.handles.free(hWnd);
      const mainWnd = emu.handles.get<WindowInfo>(emu.mainWindow);
      if (mainWnd) invalidate(mainWnd);
      emu.notifyControlOverlays();
      return 0;
    }
    return 0;
  }, 447);

  // Ordinal 451: TranslateMDISysAccel(hWndClient, lpMsg) — 6 bytes (2+4)
  user.register('TranslateMDISysAccel', 6, () => 0, 451);


  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 116: PostAppMessage(hTask, msg, wParam, lParam) — 10 bytes (2+2+2+4)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('PostAppMessage', 10, () => 1, 116); // stub: always succeed

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 608: GetForegroundWindow() — 0 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('GetForegroundWindow', 0, () => emu.mainWindow, 608);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 512: WNetGetConnection(lpLocalName, lpRemoteName, lpcbRemoteName) — 12 bytes
  // ───────────────────────────────────────────────────────────────────────────
  const WN_NOT_CONNECTED = 0x30;
  user.register('WNetGetConnection', 12, () => WN_NOT_CONNECTED, 512);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 513: WNetGetCaps(nIndex) — 2 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('WNetGetCaps', 2, () => 0, 513); // no network capabilities

  // --- Commonly needed stubs for Win16 programs (WNet, caret, misc) ---

  // OldExitWindows() — 0 bytes
  user.register('OldExitWindows', 0, () => 0, 2);

  // ExitWindows(dwReturnCode, wReserved) — 6 bytes
  user.register('ExitWindows', 6, () => {
    // In the emulator, ExitWindows terminates the app
    emu.postMessage(0, 0x0012, 0, 0); // WM_QUIT
    return 1; // success
  }, 7);

  // SetSystemTimer(hWnd, nIDEvent, uElapse, lpTimerFunc) — 10 bytes
  user.register('SetSystemTimer', 10, () => {
    // Reuse SetTimer logic: just return a non-zero timer ID
    const [, nIDEvent] = emu.readPascalArgs16([2, 2, 2, 4]);
    return nIDEvent || 1;
  }, 11);

  // GetTimerResolution() — 0 bytes
  user.register('GetTimerResolution', 0, () => 1000, 14);

  // ClipCursor(lpRect) — 4 bytes
  user.register('ClipCursor', 4, () => {
    const lpRect = emu.readArg16DWord(0);
    emu.cursorClip = lpRect ? h.readRect(lpRect) : null;
    return 0;
  }, 16);

  // SetDoubleClickTime(uInterval) — 2 bytes
  user.register('SetDoubleClickTime', 2, () => 0, 20);

  // RemoveProp(hWnd, lpString) — 6 bytes
  user.register('RemoveProp', 6, () => 0, 24);

  // GetProp(hWnd, lpString) — 6 bytes
  user.register('GetProp', 6, () => 0, 25);

  // SetProp(hWnd, lpString, hData) — 8 bytes
  user.register('SetProp', 8, () => 1, 26);

  // EnumProps(hWnd, lpEnumFunc) — 6 bytes
  user.register('EnumProps', 6, () => -1, 27);

  // AnyPopup() — 0 bytes
  user.register('AnyPopup', 0, () => 0, 52);



  // GetWindowDC(hWnd) — 2 bytes
  user.register('GetWindowDC', 2, () => {
    return getFrameDC(emu, emu.readArg16(0) || emu.mainWindow);
  }, 67);

  // SetRectEmpty(lpRect) — 4 bytes
  user.register('SetRectEmpty', 4, () => {
    const lpRect = emu.readArg16FarPtr(0);
    if (lpRect) {
      emu.memory.writeU16(lpRect, 0);
      emu.memory.writeU16(lpRect + 2, 0);
      emu.memory.writeU16(lpRect + 4, 0);
      emu.memory.writeU16(lpRect + 6, 0);
    }
    return 1;
  }, 73);

  // IconSize() — 0 bytes (returns DWORD: width in low, height in high)
  user.register('IconSize', 0, () => (32 << 16) | 32, 86);

  // DlgDirList(hDlg, lpPathSpec, nIDListBox, nIDStaticPath, uFileType) — 12 bytes
  user.register('DlgDirList', 12, () => {
    const [hDlg, lpPathSpec, nIDListBox, nIDStaticPath, uFileType] = emu.readPascalArgs16([2, 4, 2, 2, 2]);
    const pathSpecAddr = emu.resolveFarPtr(lpPathSpec);
    const pathSpec = pathSpecAddr ? emu.memory.readCString(pathSpecAddr) : '*.*';
    // console.log(`[WIN16] DlgDirList hDlg=0x${hDlg.toString(16)} pathSpec="${pathSpec}" listBox=${nIDListBox} static=${nIDStaticPath} type=0x${uFileType.toString(16)}`);

    // Find the listbox child
    const dlgWnd = emu.handles.get<WindowInfo>(hDlg);
    const lbHwnd = dlgWnd?.children?.get(nIDListBox);
    const lbWnd = lbHwnd ? emu.handles.get<WindowInfo>(lbHwnd) : null;

    if (lbWnd) {
      lbWnd.lbItems = directoryListing(emu, pathSpec, uFileType);
      lbWnd.lbItemData = lbWnd.lbItems.map(() => 0);
    }

    // Set static control text to current directory
    if (nIDStaticPath && dlgWnd) {
      const staticHwnd = dlgWnd.children?.get(nIDStaticPath);
      const staticWnd = staticHwnd ? emu.handles.get<WindowInfo>(staticHwnd) : null;
      if (staticWnd) {
        staticWnd.title = emu.shortPath(emu.currentDirs.get(emu.currentDrive) || 'C:\\');
      }
    }

    // Update pathSpec buffer to just the filename pattern
    if (pathSpecAddr) {
      const lastSlash = pathSpec.lastIndexOf('\\');
      const pattern = lastSlash >= 0 ? pathSpec.substring(lastSlash + 1) : pathSpec;
      emu.memory.writeCString(pathSpecAddr, pattern);
    }

    return 1;
  }, 100);



  // WindowFromDC(hDC) — 2 bytes
  user.register('WindowFromDC', 2, () => emu.mainWindow || 0, 117);

  // CallMsgFilter(lpMsg, nCode) — 6 bytes
  user.register('CallMsgFilter', 6, () => 0, 123);

  // GetClipboardOwner() — 0 bytes
  user.register('GetClipboardOwner', 0, () => 0, 140);

  // CountClipboardFormats() — 0 bytes
  user.register('CountClipboardFormats', 0, () => 0, 143);

  // EnumClipboardFormats(format) — 2 bytes
  user.register('EnumClipboardFormats', 2, () => 0, 144);

  // GetClipboardFormatName(format, lpszFormatName, cchMaxCount) — 8 bytes
  user.register('GetClipboardFormatName', 8, () => 0, 146);

  // SetClipboardViewer(hWndNewViewer) — 2 bytes
  user.register('SetClipboardViewer', 2, () => 0, 147);

  // GetClipboardViewer() — 0 bytes
  user.register('GetClipboardViewer', 0, () => 0, 148);

  // ChangeClipboardChain(hWndRemove, hWndNewNext) — 4 bytes
  user.register('ChangeClipboardChain', 4, () => 0, 149);







  // SetCaretBlinkTime(uMSeconds) — 2 bytes
  user.register('SetCaretBlinkTime', 2, () => { emu.callApi('USER32.DLL:SetCaretBlinkTime', emu.readArg16(0)); return 0; }, 168);

  // GetCaretBlinkTime() — 0 bytes
  user.register('GetCaretBlinkTime', 0, () => emu.caretBlinkTime, 169);

  // ArrangeIconicWindows(hWnd) — 2 bytes
  user.register('ArrangeIconicWindows', 2, () => 0, 170);

  // SwitchToThisWindow(hWnd, fAltTab) — 4 bytes
  user.register('SwitchToThisWindow', 4, () => 0, 172);

  // KillSystemTimer(hWnd, uIDEvent) — 4 bytes
  user.register('KillSystemTimer', 4, () => 1, 182);

  // SwapMouseButton(fSwap) — 2 bytes
  user.register('SwapMouseButton', 2, () => 0, 186);

  // SetSysModalWindow(hWnd) — 2 bytes
  user.register('SetSysModalWindow', 2, () => 0, 188);

  // GetSysModalWindow() — 0 bytes
  user.register('GetSysModalWindow', 0, () => 0, 189);

  // ChildWindowFromPoint(hWndParent, pt) — 6 bytes (2+4)
  user.register('ChildWindowFromPoint', 6, () => {
    const [hWndParent, pt] = emu.readPascalArgs16([2, 4]);
    const x = pt & 0xFFFF, y = (pt >>> 16) & 0xFFFF;
    const parent = emu.handles.get<WindowInfo>(hWndParent);
    if (!parent?.childList) return hWndParent;
    for (let i = parent.childList.length - 1; i >= 0; i--) {
      const childHwnd = parent.childList[i];
      const child = emu.handles.get<WindowInfo>(childHwnd);
      if (!child || !child.visible) continue;
      if (x >= child.x && y >= child.y && x < child.x + child.width && y < child.y + child.height) {
        return childHwnd;
      }
    }
    return hWndParent;
  }, 191);

  // InSendMessage() — 0 bytes
  user.register('InSendMessage', 0, () => 0, 192);

  // DlgDirListComboBox(hDlg, lpPathSpec, nIDComboBox, nIDStaticPath, uFileType) — 12 bytes
  user.register('DlgDirListComboBox', 12, () => {
    const [hDlg, lpPathSpec, nIDComboBox, nIDStaticPath, uFileType] = emu.readPascalArgs16([2, 4, 2, 2, 2]);
    const DDL_DRIVES = 0x4000;
    const DDL_EXCLUSIVE = 0x8000;
    const DDL_DIRECTORY = 0x0010;

    const pathSpecAddr = emu.resolveFarPtr(lpPathSpec);
    const pathSpec = pathSpecAddr ? emu.memory.readCString(pathSpecAddr) : '*.*';
    // console.log(`[WIN16] DlgDirListComboBox hDlg=0x${hDlg.toString(16)} pathSpec="${pathSpec}" comboBox=${nIDComboBox} type=0x${uFileType.toString(16)}`);

    const dlgWnd = emu.handles.get<WindowInfo>(hDlg);
    const cbHwnd = dlgWnd?.children?.get(nIDComboBox);
    const cbWnd = cbHwnd ? emu.handles.get<WindowInfo>(cbHwnd) : null;

    if (cbWnd) {
      cbWnd.lbItems = [];
      cbWnd.lbItemData = [];
      const exclusive = !!(uFileType & DDL_EXCLUSIVE);

      if (!exclusive || !(uFileType & DDL_DRIVES)) {
        const entries = emu.shortListing(emu.resolvePath(pathSpec));
        for (const entry of entries) {
          if (entry.isDir && (uFileType & DDL_DIRECTORY)) {
            cbWnd.lbItems.push(`[${entry.name.toLowerCase()}]`);
            cbWnd.lbItemData!.push(0);
          } else if (!entry.isDir) {
            cbWnd.lbItems.push(entry.name.toLowerCase());
            cbWnd.lbItemData!.push(0);
          }
        }
      }

      if (uFileType & DDL_DRIVES) {
        cbWnd.lbItems.push('[-c-]');
        cbWnd.lbItemData!.push(0);
      }
    }

    if (nIDStaticPath && dlgWnd) {
      const staticHwnd = dlgWnd.children?.get(nIDStaticPath);
      const staticWnd = staticHwnd ? emu.handles.get<WindowInfo>(staticHwnd) : null;
      if (staticWnd) {
        staticWnd.title = emu.shortPath(emu.currentDirs.get(emu.currentDrive) || 'C:\\');
      }
    }

    return 1;
  }, 195);

  // EnumTaskWindows(hTask, lpEnumFunc, lParam) — 10 bytes (2+4+4)
  user.register('EnumTaskWindows', 10, () => 1, 225);


  // GetSystemDebugState() — 0 bytes
  user.register('GetSystemDebugState', 0, () => 0, 231);

  // SetParent(hWndChild, hWndNewParent) — 4 bytes
  user.register('SetParent', 4, () => 0, 233);

  // GetDialogBaseUnits() — 0 bytes (DWORD: x in low, y in high)
  user.register('GetDialogBaseUnits', 0, () => (16 << 16) | 8, 243);

  // GetCursor() — 0 bytes
  user.register('GetCursor', 0, () => emu.currentCursor || 0, 247);

  // GetOpenClipboardWindow() — 0 bytes
  user.register('GetOpenClipboardWindow', 0, () => 0, 248);


  // ShowOwnedPopups(hWnd, fShow) — 4 bytes
  user.register('ShowOwnedPopups', 4, () => 0, 265);

  // GetFreeSystemResources(fuSysResource) — 2 bytes
  user.register('GetFreeSystemResources', 2, () => 90, 284); // 90% free

  // GetDesktopWindow() — already have 286, also add alias for name
  // (286 is already registered as ord_286)

  // LockWindowUpdate(hWndLock) — 2 bytes
  user.register('LockWindowUpdate', 2, () => (lockUpdate(emu, emu.readArg16(0)) ? 1 : 0), 294);

  // GetClipCursor(lpRect) — 4 bytes
  user.register('GetClipCursor', 4, () => 0, 309);

  // SubtractRect(lprcDst:4, lprcSrc1:4, lprcSrc2:4) — 12 bytes
  // Computes lprcDst = lprcSrc1 minus the intersection with lprcSrc2.
  // Only works when the result is a single rectangle (one full edge overlap).
  user.register('SubtractRect', 12, () => {
    const [lprcDst, lprcSrc1, lprcSrc2] = emu.readPascalArgs16([4, 4, 4]);
    if (!lprcDst || !lprcSrc1 || !lprcSrc2) return 0;
    // Read Win16 RECTs (4 x INT16 = 8 bytes each)
    const s1L = emu.memory.readI16(lprcSrc1), s1T = emu.memory.readI16(lprcSrc1 + 2);
    const s1R = emu.memory.readI16(lprcSrc1 + 4), s1B = emu.memory.readI16(lprcSrc1 + 6);
    const s2L = emu.memory.readI16(lprcSrc2), s2T = emu.memory.readI16(lprcSrc2 + 2);
    const s2R = emu.memory.readI16(lprcSrc2 + 4), s2B = emu.memory.readI16(lprcSrc2 + 6);
    // Start with src1
    let dL = s1L, dT = s1T, dR = s1R, dB = s1B;
    // Check if src2 intersects src1
    if (s2L < s1R && s2R > s1L && s2T < s1B && s2B > s1T) {
      // src2 spans full width of src1 — subtract from top or bottom
      if (s2L <= s1L && s2R >= s1R) {
        if (s2T <= s1T) dT = Math.min(s2B, s1B);      // subtract from top
        else if (s2B >= s1B) dB = Math.max(s2T, s1T);  // subtract from bottom
      }
      // src2 spans full height of src1 — subtract from left or right
      else if (s2T <= s1T && s2B >= s1B) {
        if (s2L <= s1L) dL = Math.min(s2R, s1R);       // subtract from left
        else if (s2R >= s1R) dR = Math.max(s2L, s1L);   // subtract from right
      }
    }
    emu.memory.writeI16(lprcDst, dL);
    emu.memory.writeI16(lprcDst + 2, dT);
    emu.memory.writeI16(lprcDst + 4, dR);
    emu.memory.writeI16(lprcDst + 6, dB);
    return (dL !== dR && dT !== dB) ? 1 : 0;
  }, 373);

  // UnregisterClass(lpClassName, hInstance) — 6 bytes
  user.register('UnregisterClass', 6, () => 1, 403);

  // DrawFocusRect(hDC, lpRect) — 6 bytes (already registered as ord_466)
  // (466 is already registered)

  // SetScrollInfo(hWnd, nBar, lpScrollInfo, fRedraw) — 10 bytes
  user.register('SetScrollInfo', 10, () => 0, 475);

  // GetScrollInfo(hWnd, nBar, lpScrollInfo) — 8 bytes
  user.register('GetScrollInfo', 8, () => 0, 476);

  // EnableScrollBar(hWnd, wSBflags, wArrows) — 6 bytes
  user.register('EnableScrollBar', 6, () => 1, 482);

  // --- WNet stubs (all return WN_NOT_SUPPORTED = 0x01) ---
  const WN_NOT_SUPPORTED = 0x01;

  // WNetDeviceMode(hWnd) — 2 bytes
  user.register('WNetDeviceMode', 2, () => WN_NOT_SUPPORTED, 514);

  // WNetBrowseDialog(hWnd, wType, lpszPath) — 8 bytes
  user.register('WNetBrowseDialog', 8, () => WN_NOT_SUPPORTED, 515);

  // WNetGetUser(lpszUser, lpcchBuffer) — 8 bytes
  user.register('WNetGetUser', 8, () => WN_NOT_SUPPORTED, 516);

  // WNetAddConnection(lpszNetPath, lpszPassword, lpszLocalName) — 12 bytes
  user.register('WNetAddConnection', 12, () => WN_NOT_SUPPORTED, 517);

  // WNetCancelConnection(lpszName, fForce) — 6 bytes
  user.register('WNetCancelConnection', 6, () => WN_NOT_SUPPORTED, 518);

  // WNetGetError(lpError) — 4 bytes
  user.register('WNetGetError', 4, () => WN_NOT_SUPPORTED, 519);

  // WNetGetErrorText(nError, lpBuffer, lpcbBuffer) — 10 bytes (2+4+4)
  user.register('WNetGetErrorText', 10, () => WN_NOT_SUPPORTED, 520);

  // WNetRestoreConnection(hWnd, lpszDevice) — 6 bytes
  user.register('WNetRestoreConnection', 6, () => WN_NOT_SUPPORTED, 523);

  // WNetConnectDialog(hWnd, wType) — 4 bytes
  user.register('WNetConnectDialog', 4, () => WN_NOT_SUPPORTED, 525);

  // WNetDisconnectDialog(hWnd, wType) — 4 bytes
  user.register('WNetDisconnectDialog', 4, () => WN_NOT_SUPPORTED, 526);

  // WNetConnectionDialog(hWnd, wType) — 4 bytes
  user.register('WNetConnectionDialog', 4, () => WN_NOT_SUPPORTED, 527);

  // WNetGetDirectoryType(lpszDir, lpnType) — 8 bytes
  user.register('WNetGetDirectoryType', 8, () => {
    // Write 0 (not a network directory) to the output pointer
    const lpnType = emu.readArg16FarPtr(0);
    if (lpnType) emu.memory.writeU16(lpnType, 0);
    return 0; // WN_SUCCESS
  }, 530);

  // WNetDirectoryNotify(hWnd, lpDir, wOper) — 8 bytes
  user.register('WNetDirectoryNotify', 8, () => 0, 531);

  // WNetGetPropertyText(iButton, nPropSel, lpszName, lpszButtonName, nButtonNameLen, nType) — 14 bytes
  user.register('WNetGetPropertyText', 14, () => WN_NOT_SUPPORTED, 532);

  // SetForegroundWindow(hWnd) — 2 bytes
  user.register('SetForegroundWindow', 2, () => 1, 609);

  // WNetErrorText(nError, lpBuffer, nBufferSize) — 8 bytes (word+ptr+word)
  user.register('WNetErrorText', 8, () => WN_NOT_SUPPORTED, 499);

  // WNetPropertyDialog(hwnd, iButton, nPropSel, lpszName, nType) — 12 bytes (word+word+word+ptr+word)
  user.register('WNetPropertyDialog', 12, () => WN_NOT_SUPPORTED, 529);

  // OpenDriver(lpDriverName, lpSectionName, lParam) — 12 bytes (ptr+ptr+long)
  user.register('OpenDriver', 12, () => 0, 252);

  // CloseDriver(hDriver, lParam1, lParam2) — 10 bytes (word+long+long)
  user.register('CloseDriver', 10, () => 0, 253);

  // GetMessageExtraInfo() — 0 bytes
  user.register('GetMessageExtraInfo', 0, () => 0, 288);

  // DragObject(hwndParent, hwndFrom, wFmt, dwData, hCursor) — 12 bytes (word+word+word+long+word)
  user.register('DragObject', 12, () => 0, 464);
}
