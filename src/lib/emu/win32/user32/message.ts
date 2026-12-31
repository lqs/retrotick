import { statusBarMessage } from './status-bar';
import { mdiClientMessage } from './mdi-client';
import { listViewMessage } from './list-view';
import { toolbarMessage } from './toolbar';
import { invalidate, takePaint, validate } from '../../update-area';
import {
} from '../types';
import { scrollBarMessage } from './scroll';
import { animateMessage, progressMessage } from './progress-animate';
import { drawOwnerButton, isOwnerDrawButton } from '../../emu-render';
import type { Emulator, WinMsg } from '../../emulator';
import type { WindowInfo, TreeViewItem } from './types';
import { builtinDialogCode } from './dialog-code';
import { writeMsgStruct, getClientSize, selectComboItem } from './_helpers';
import { WM_LBUTTONDOWN, WM_RBUTTONDOWN, WM_SETCURSOR } from '../types';
import { activateWindow } from './activation';
import { topLevelOf } from './top-level';
import { encodeMBCS } from '../../memory';
import { emuCompleteThunk } from '../../emu-exec';
import { getNextCascadePos } from '../../emulator';
import {
  WM_QUIT, WM_PAINT, WM_ERASEBKGND,
  WM_SETTEXT, WM_GETTEXT, WM_GETTEXTLENGTH,
  WM_CREATE, WM_NCCREATE,
  WM_TIMER, PM_REMOVE, CW_USEDEFAULT,
  TBM_GETPOS, TBM_GETRANGEMIN, TBM_GETRANGEMAX,
  TBM_SETPOS, TBM_SETRANGE, TBM_SETRANGEMIN, TBM_SETRANGEMAX,
  WM_GETDLGCODE } from '../types';
import { choosesCursor, setClassCursor, setCursorParam } from './cursor';
import { runMessageHooks } from './hooks';
import { registerMessageRetrieval } from './message-retrieval';
import { drawListItems, LB_DRAWITEMS, listItemHeight } from './owner-drawn-list';
import { translateMessage } from './translate-message';
import { prepareCreateStruct, sendNcCalcSize } from './create-messages';

export function registerMessage(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  registerMessageRetrieval(emu);

  // GetMessageExtraInfo() → LPARAM
  user32.register('GetMessageExtraInfo', 0, () => 0);

  user32.register('TranslateMessage', 1, () => {
    const pMsg = emu.readArg(0);
    const [hwnd, message, wParam, lParam] = [0, 4, 8, 12].map(offset => emu.memory.readU32(pMsg + offset));
    return translateMessage(emu, hwnd, message, wParam, lParam);
  });

  const dispatchMessage = (msg: WinMsg, after: (ret: number) => number | undefined = ret => ret, chooseCursor = true): number | undefined => {
    const { hwnd, message, wParam, lParam } = msg;
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!wnd) return after(0);

    // WM_TIMER with non-zero lParam: call the timer callback directly
    // lpTimerFunc signature: void CALLBACK TimerProc(HWND, UINT, UINT_PTR, DWORD)
    if (message === WM_TIMER && lParam !== 0) {
      return emu.tailCallWndProc(lParam, hwnd, message, wParam, Date.now() & 0xFFFFFFFF, ret => {
        // WS_CLIPCHILDREN: repaint visible child windows that may have been drawn over
        const WS_CLIPCHILDREN = 0x02000000;
        if (hwnd === emu.mainWindow && (wnd.style & WS_CLIPCHILDREN) && wnd.childList) {
          for (const childHwnd of wnd.childList) {
            const child = emu.handles.get<WindowInfo>(childHwnd);
            if (child && child.visible && child.wndProc && child.width > 0 && child.height > 0) {
              invalidate(child, null, true);
              emu.callWndProc(child.wndProc, childHwnd, WM_PAINT, 0, 0);
            }
          }
        }
        return after(ret);
      });
    }

    if (message === WM_LBUTTONDOWN || message === WM_RBUTTONDOWN) {
      const top = topLevelOf(emu, hwnd);
      if (top && emu.activeWindow && top.hwnd !== emu.activeWindow) activateWindow(emu, top.hwnd);
    }

    // Track whether endPaint was called during WM_PAINT
    const trackPaint = message === WM_PAINT && hwnd === emu.mainWindow;
    if (trackPaint) emu._dispatchPaintUsedBeginPaint = false;

    if (chooseCursor && choosesCursor(emu, message)) {
      const param = setCursorParam(message);
      if (wnd.wndProc) return emu.tailCallWndProc(wnd.wndProc, hwnd, WM_SETCURSOR, hwnd, param, () => dispatchMessage(msg, after, false));
      setClassCursor(emu, hwnd, param);
    }

    // For built-in controls (wndProc=0), handle the message internally
    if (!wnd.wndProc) return after(handleBuiltinMessage(hwnd, message, wParam, lParam) ?? 0);

    return emu.tailCallWndProc(wnd.wndProc, hwnd, message, wParam, lParam, ret => {
      // After WM_TIMER: populate Applications tab ListView from processRegistry
      if (message === WM_TIMER && emu.processRegistry) updateTaskListView(emu, hwnd);

      // After WM_PAINT dispatch, notify overlays if BeginPaint/EndPaint wasn't called
      // (e.g. Delphi apps). Apps that do call BeginPaint already get overlays via endPaint.
      if (trackPaint && !emu._dispatchPaintUsedBeginPaint) emu.notifyControlOverlays();
      return after(ret);
    });
  };
  emu._dispatchMessage = dispatchMessage;

  user32.register('DispatchMessageA', 1, () => {
    const pMsg = emu.readArg(0);
    const field = (index: number) => emu.memory.readU32(pMsg + index * 4);
    return dispatchMessage({ hwnd: field(0), message: field(1), wParam: field(2), lParam: field(3) });
  });

  user32.register('PostMessageA', 4, () => {
    const hwnd = emu.readArg(0);
    const message = emu.readArg(1);
    const wParam = emu.readArg(2);
    const lParam = emu.readArg(3);
    emu.postMessage(hwnd, message, wParam, lParam);
    return 1;
  });


  const handleBuiltinMessage = (hwnd: number, message: number, wParam: number, lParam: number, wide = false): number | null | undefined => {
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!wnd) return null;

    const readText = (ptr: number): string =>
      !ptr ? '' : wide ? emu.memory.readUTF16String(ptr) : emu.memory.readCString(ptr);
    const writeText = (ptr: number, text: string): void => {
      if (wide) emu.memory.writeUTF16String(ptr, text); else emu.memory.writeCString(ptr, text);
    };

    const lengthOf = (text: string): number => (wide ? text.length : encodeMBCS(text).length);

    // MDIClient message handling
    const cls = (wnd.classInfo?.baseClassName || wnd.classInfo?.className || '').toUpperCase();
    if (message === WM_GETDLGCODE) return builtinDialogCode(cls, wnd.style);
    if (cls === 'SCROLLBAR') {
      const answer = scrollBarMessage(emu, wnd, message, wParam, lParam);
      if (typeof answer === 'number') return answer;
    }
    if (cls === 'SYSLISTVIEW32') {
      const answer = listViewMessage(emu, hwnd, wnd, message, wParam, lParam, !!wide);
      if (answer !== null) return answer;
    }
    if (cls === 'TOOLBARWINDOW32') {
      const answer = toolbarMessage(emu, hwnd, wnd, message, wParam, lParam, !!wide);
      if (answer !== null) return answer;
    }
    if (cls === 'MDICLIENT') {
      const answer = mdiClientMessage(emu, wnd, message, wParam, lParam, !!wide);
      if (answer !== null) return answer;
      if (message === WM_PAINT || message === WM_ERASEBKGND) return emu.defWindowProc!(!!wide, hwnd, message, wParam, lParam);
    }

    if (message === WM_SETTEXT && lParam) {
      const newTitle = wide ? emu.memory.readUTF16String(lParam) : emu.memory.readCString(lParam);
      const cls = (wnd.classInfo?.baseClassName || wnd.classInfo?.className || '').toUpperCase();
      if (cls === 'EDIT') {
        console.log(`[EDIT] WM_SETTEXT hwnd=0x${hwnd.toString(16)} text="${newTitle}"`);
      }
      if (newTitle !== wnd.title) {
        wnd.title = newTitle;
        if (wnd.domInput) wnd.domInput.value = newTitle;
        if (hwnd === emu.mainWindow) emu.onWindowChange?.(wnd);
        if (wnd.parent && wnd.parent === emu.mainWindow) {
          const parentWnd = emu.handles.get<WindowInfo>(wnd.parent);
          if (parentWnd) { invalidate(parentWnd); }
        }
        emu.notifyControlOverlays();
      }
      return 1;
    }

    if (message === WM_GETTEXT && lParam && wParam > 0) {
      const text = wnd.title || '';
      const cls = (wnd.classInfo?.baseClassName || wnd.classInfo?.className || '').toUpperCase();
      if (cls === 'EDIT') {
        console.log(`[EDIT] WM_GETTEXT hwnd=0x${hwnd.toString(16)} text="${text}" maxChars=${wParam}`);
      }
      if (wide) {
        const maxChars = Math.min(text.length, (wParam >>> 0) - 1);
        for (let i = 0; i < maxChars; i++) {
          emu.memory.writeU16(lParam + i * 2, text.charCodeAt(i));
        }
        emu.memory.writeU16(lParam + maxChars * 2, 0);
        return maxChars;
      } else {
        const encoded = encodeMBCS(text);
        const maxBytes = Math.min(encoded.length, (wParam >>> 0) - 1);
        for (let i = 0; i < maxBytes; i++) {
          emu.memory.writeU8(lParam + i, encoded[i]);
        }
        emu.memory.writeU8(lParam + maxBytes, 0);
        return maxBytes;
      }
    }

    if (message === WM_GETTEXTLENGTH) {
      const text = wnd.title || '';
      // For EDIT controls, return length with \r\n line endings (matching EM_GETHANDLE buffer)
      const cls = (wnd.classInfo?.baseClassName || wnd.classInfo?.className || '').toUpperCase();
      if (cls === 'EDIT') {
        return encodeMBCS(text.replace(/\r?\n/g, '\r\n')).length;
      }
      return encodeMBCS(text).length;
    }

    // BM_SETCHECK (0x00F1)
    if (message === 0x00F1) {
      wnd.checked = wParam & 0x3;
      return 0;
    }

    // BM_GETCHECK (0x00F0)
    if (message === 0x00F0) {
      return wnd.checked ?? 0;
    }

    // STM_SETIMAGE (0x0172)
    if (message === 0x0172) {
      const old = wnd.hImage ?? 0;
      wnd.hImage = lParam;
      // Mark parent for repaint
      if (wnd.parent) {
        const parentWnd = emu.handles.get<WindowInfo>(wnd.parent);
        if (parentWnd) invalidate(parentWnd);
      }
      return old;
    }

    // STM_GETIMAGE (0x0173)
    if (message === 0x0173) {
      return wnd.hImage ?? 0;
    }

    // WM_SETFONT (0x0030)
    if (message === 0x0030) {
      wnd.hFont = wParam;
      return 0;
    }

    // WM_GETFONT (0x0031)
    if (message === 0x0031) {
      return wnd.hFont ?? 0;
    }

    // Trackbar messages (TBM_*) — only handle for trackbar controls
    if (message >= TBM_GETPOS && message <= TBM_SETRANGEMAX && wnd.classInfo.className.toUpperCase() === 'MSCTLS_TRACKBAR32') {
      if (message === TBM_GETPOS) return wnd.trackPos ?? 0;
      if (message === TBM_GETRANGEMIN) return wnd.trackMin ?? 0;
      if (message === TBM_GETRANGEMAX) return wnd.trackMax ?? 100;
      if (message === TBM_SETPOS) {
        wnd.trackPos = lParam | 0;
        if (wParam) emu.notifyControlOverlays();
        return 0;
      }
      if (message === TBM_SETRANGE) {
        wnd.trackMin = lParam & 0xFFFF;
        wnd.trackMax = (lParam >> 16) & 0xFFFF;
        if (wParam) emu.notifyControlOverlays();
        return 0;
      }
      if (message === TBM_SETRANGEMIN) {
        wnd.trackMin = lParam | 0;
        if (wParam) emu.notifyControlOverlays();
        return 0;
      }
      if (message === TBM_SETRANGEMAX) {
        wnd.trackMax = lParam | 0;
        if (wParam) emu.notifyControlOverlays();
        return 0;
      }
    }

    // Superclassed controls (e.g. Delphi's TComboBox over COMBOBOX) carry the
    // base class in baseClassName — built-in message handling keys off it.
    const cn = (wnd.classInfo?.baseClassName || wnd.classInfo?.className || '').toUpperCase();

    if (cn === 'MSCTLS_PROGRESS32' || cn === 'SYSANIMATE32') {
      const result = (cn === 'SYSANIMATE32' ? animateMessage : progressMessage)(emu, wnd, message, wParam, lParam);
      if (result !== undefined) return result;
    }

    // Edit control messages (EM_*)
    if (cn === 'EDIT') {
      const EM_GETSEL    = 0x00B0;
      const EM_SETSEL    = 0x00B1;
      const EM_GETRECT   = 0x00B2;
      const EM_GETLINE   = 0x00C4;
      const EM_REPLACESEL = 0x00C2;
      const EM_GETLINECOUNT = 0x00BA;
      const EM_LINEINDEX = 0x00BB;
      const EM_LINELENGTH = 0x00C1;
      const EM_LINEFROMCHAR = 0x00C9;
      const EM_LIMITTEXT = 0x00C5;
      const EM_GETLIMITTEXT = 0x00D5;
      const EM_SETMODIFY = 0x00B9;
      const EM_GETMODIFY = 0x00B8;
      const EM_SETREADONLY = 0x00CF;
      const EM_SETPASSWORDCHAR = 0x00CC;
      const EM_GETPASSWORDCHAR = 0x00D2;
      const EM_EMPTYUNDOBUFFER = 0x00CD;
      const EM_CANUNDO = 0x00C6;
      const EM_UNDO = 0x00C7;
      const EM_GETFIRSTVISIBLELINE = 0x00CE;
      const EM_SCROLL = 0x00B5;
      const EM_SCROLLCARET = 0x00B7;
      const EM_SETMARGINS = 0x00D3;
      const EM_GETMARGINS = 0x00D4;
      const ES_PASSWORD = 0x0020;
      const ES_READONLY = 0x0800;

      const text = wnd.title || '';

      if (message === EM_GETSEL) {
        if (wnd.domInput && wnd.domInput === document.activeElement) {
          wnd.editSelStart = wnd.domInput.selectionStart ?? 0;
          wnd.editSelEnd = wnd.domInput.selectionEnd ?? 0;
        }
        const start = wnd.editSelStart ?? text.length;
        const end = wnd.editSelEnd ?? text.length;
        if (wParam) emu.memory.writeU32(wParam, start);
        if (lParam) emu.memory.writeU32(lParam, end);
        return (start & 0xFFFF) | ((end & 0xFFFF) << 16);
      }
      if (message === EM_SETSEL) {
        let start = wParam | 0;
        let end = lParam | 0;
        if (start === -1) { start = 0; end = 0; } // deselect
        if (end === -1) end = text.length; // select to end
        if (start < 0) start = 0;
        if (end > text.length) end = text.length;
        wnd.editSelStart = start;
        wnd.editSelEnd = end;
        // Sync selection to DOM textarea
        if (wnd.domInput) {
          wnd.domInput.selectionStart = start;
          wnd.domInput.selectionEnd = end;
        }
        return 0;
      }
      if (message === EM_REPLACESEL) {
        const replacement = lParam
          ? (wide ? emu.memory.readUTF16String(lParam) : emu.memory.readCString(lParam))
          : '';
        const start = wnd.editSelStart ?? text.length;
        const end = wnd.editSelEnd ?? text.length;
        const s = Math.min(start, end);
        const e = Math.max(start, end);
        wnd.title = text.substring(0, s) + replacement + text.substring(e);
        const newPos = s + replacement.length;
        wnd.editSelStart = newPos;
        wnd.editSelEnd = newPos;
        wnd.editModified = true;
        emu.notifyControlOverlays();
        return 0;
      }
      if (message === EM_GETLINECOUNT) {
        if (!text) return 1;
        return text.split('\n').length;
      }
      if (message === EM_GETLINE) {
        const lineIdx = wParam;
        const lines = text.split('\n');
        const line = lines[lineIdx] || '';
        if (lParam) {
          // First word at lParam is the buffer size (pre-filled by caller)
          const bufSize = emu.memory.readU16(lParam);
          const maxChars = Math.min(line.length, bufSize > 0 ? bufSize - 1 : line.length);
          if (wide) {
            for (let i = 0; i < maxChars; i++) emu.memory.writeU16(lParam + i * 2, line.charCodeAt(i));
            emu.memory.writeU16(lParam + maxChars * 2, 0);
          } else {
            const enc = encodeMBCS(line);
            const mb = Math.min(enc.length, bufSize > 0 ? bufSize - 1 : enc.length);
            for (let i = 0; i < mb; i++) emu.memory.writeU8(lParam + i, enc[i]);
            emu.memory.writeU8(lParam + maxChars, 0);
          }
          return maxChars;
        }
        return line.length;
      }
      if (message === EM_LINEINDEX) {
        const lineIdx = wParam === -1 ? 0 : wParam; // -1 = current line
        const lines = text.split('\n');
        let charIdx = 0;
        for (let i = 0; i < lineIdx && i < lines.length; i++) charIdx += lines[i].length + 1;
        return charIdx;
      }
      if (message === EM_LINELENGTH) {
        const charIdx = wParam === -1 ? 0 : wParam;
        const lines = text.split('\n');
        let pos = 0;
        for (const line of lines) {
          if (charIdx <= pos + line.length) return line.length;
          pos += line.length + 1;
        }
        return 0;
      }
      if (message === EM_LINEFROMCHAR) {
        const charIdx = wParam === -1 ? (wnd.editSelStart ?? 0) : wParam;
        const lines = text.split('\n');
        let pos = 0;
        for (let i = 0; i < lines.length; i++) {
          if (charIdx <= pos + lines[i].length) return i;
          pos += lines[i].length + 1;
        }
        return lines.length - 1;
      }
      if (message === EM_LIMITTEXT) {
        wnd.editLimit = wParam || 0;
        return 0;
      }
      if (message === EM_GETLIMITTEXT) {
        return wnd.editLimit || 30000;
      }
      if (message === EM_SETMODIFY) {
        wnd.editModified = !!wParam;
        return 0;
      }
      if (message === EM_GETMODIFY) {
        return wnd.editModified ? 1 : 0;
      }
      if (message === EM_SETREADONLY) {
        if (wParam) wnd.style |= ES_READONLY;
        else wnd.style &= ~ES_READONLY;
        return 1;
      }
      if (message === EM_SETPASSWORDCHAR) {
        if (wParam) wnd.style |= ES_PASSWORD;
        else wnd.style &= ~ES_PASSWORD;
        return 0;
      }
      if (message === EM_GETPASSWORDCHAR) {
        return (wnd.style & ES_PASSWORD) ? 0x2A : 0; // '*' or 0
      }
      if (message === EM_GETRECT) {
        if (lParam) {
          emu.memory.writeU32(lParam, 2);      // left margin
          emu.memory.writeU32(lParam + 4, 0);  // top
          emu.memory.writeU32(lParam + 8, wnd.width - 2);
          emu.memory.writeU32(lParam + 12, wnd.height);
        }
        return 0;
      }
      // EM_SETHANDLE: set the edit control's text buffer (used by Notepad)
      const EM_SETHANDLE = 0x00BC;
      const EM_GETHANDLE = 0x00BD;
      if (message === EM_SETHANDLE) {
        const handle = wParam;
        if (handle) {
          // wParam is a local memory handle — in our emulator it's a direct pointer
          // Read UTF-16 string from the buffer
          const newText = emu.memory.readUTF16String(handle);
          wnd.title = newText;
          if (wnd.domInput) wnd.domInput.value = newText;
          wnd.editBufferHandle = handle;
          emu.notifyControlOverlays();
        }
        return 0;
      }
      if (message === EM_GETHANDLE) {
        // Sync current text (possibly edited via DOM) back to x86 memory buffer
        let handle = wnd.editBufferHandle;
        if (handle && wnd.title !== undefined) {
          // DOM textarea uses \n, but Win32 Edit buffer expects \r\n
          const text = wnd.title.replace(/\r?\n/g, '\r\n');
          const neededBytes = (text.length + 1) * 2; // UTF-16 + null
          // Reallocate if buffer is too small
          const currentSize = emu.heapSize(handle);
          if (currentSize < neededBytes) {
            handle = emu.reallocHeap(handle, neededBytes);
            wnd.editBufferHandle = handle;
          }
          // Write UTF-16 text to buffer
          for (let i = 0; i < text.length; i++) {
            emu.memory.writeU16(handle + i * 2, text.charCodeAt(i));
          }
          emu.memory.writeU16(handle + text.length * 2, 0);
        }
        return handle || 0;
      }
      // Clipboard messages for EDIT controls
      const WM_CUT = 0x0300, WM_COPY = 0x0301, WM_PASTE = 0x0302, WM_CLEAR = 0x0303;
      if (message === WM_COPY || message === WM_CUT) {
        const start = wnd.editSelStart ?? 0;
        const end = wnd.editSelEnd ?? 0;
        const s = Math.min(start, end), e = Math.max(start, end);
        if (s !== e) {
          emu._clipboardText = text.substring(s, e);
          if (message === WM_CUT) {
            wnd.title = text.substring(0, s) + text.substring(e);
            wnd.editSelStart = s;
            wnd.editSelEnd = s;
            wnd.editModified = true;
            if (wnd.domInput) { wnd.domInput.value = wnd.title; wnd.domInput.selectionStart = wnd.domInput.selectionEnd = s; }
            emu.notifyControlOverlays();
          }
        }
        return 0;
      }
      if (message === WM_PASTE) {
        if (emu._clipboardText) {
          const start = wnd.editSelStart ?? text.length;
          const end = wnd.editSelEnd ?? text.length;
          const s = Math.min(start, end), e = Math.max(start, end);
          const newText = text.substring(0, s) + emu._clipboardText + text.substring(e);
          wnd.title = newText;
          const newPos = s + emu._clipboardText.length;
          wnd.editSelStart = newPos;
          wnd.editSelEnd = newPos;
          wnd.editModified = true;
          if (wnd.domInput) { wnd.domInput.value = wnd.title; wnd.domInput.selectionStart = wnd.domInput.selectionEnd = newPos; }
          emu.notifyControlOverlays();
        }
        return 0;
      }
      if (message === WM_CLEAR) {
        const start = wnd.editSelStart ?? 0;
        const end = wnd.editSelEnd ?? 0;
        const s = Math.min(start, end), e = Math.max(start, end);
        if (s !== e) {
          wnd.title = text.substring(0, s) + text.substring(e);
          wnd.editSelStart = s;
          wnd.editSelEnd = s;
          wnd.editModified = true;
          if (wnd.domInput) { wnd.domInput.value = wnd.title; wnd.domInput.selectionStart = wnd.domInput.selectionEnd = s; }
          emu.notifyControlOverlays();
        }
        return 0;
      }

      if (message === EM_EMPTYUNDOBUFFER) return 0;
      if (message === EM_CANUNDO) return 0; // no undo support
      if (message === EM_UNDO) return 0;
      if (message === EM_GETFIRSTVISIBLELINE) return 0;
      if (message === EM_SCROLL) return 0;
      if (message === EM_SCROLLCARET) {
        if (wnd.domInput) {
          // Focus + setSelectionRange scrolls the textarea to show the caret
          wnd.domInput.focus();
          const pos = wnd.editSelStart ?? 0;
          wnd.domInput.setSelectionRange(pos, wnd.editSelEnd ?? pos);
        }
        return 0;
      }
      if (message === EM_SETMARGINS) return 0;
      if (message === EM_GETMARGINS) return 0;
    }

    // ListBox messages
    if (cn === 'LISTBOX') {
      const LB_ADDSTRING     = 0x0180;
      const LB_INSERTSTRING  = 0x0181;
      const LB_DELETESTRING  = 0x0182;
      const LB_SELITEMRANGEEX = 0x0183;
      const LB_RESETCONTENT  = 0x0184;
      const LB_SETSEL        = 0x0185;
      const LB_SETCURSEL     = 0x0186;
      const LB_GETSEL        = 0x0187;
      const LB_GETCURSEL     = 0x0188;
      const LB_GETTEXT       = 0x0189;
      const LB_GETTEXTLEN    = 0x018A;
      const LB_GETCOUNT      = 0x018B;
      const LB_SELECTSTRING  = 0x018C;
      const LB_GETSELCOUNT   = 0x0190;
      const LB_GETSELITEMS   = 0x0191;
      const LB_SETTOPINDEX   = 0x0197;
      const LB_GETITEMRECT   = 0x0198;
      const LB_GETITEMDATA   = 0x0199;
      const LB_SETITEMDATA   = 0x019A;
      const LB_SETITEMHEIGHT = 0x01A0;
      const LB_GETITEMHEIGHT = 0x01A1;
      const LB_FINDSTRING    = 0x018F;
      const LB_FINDSTRINGEXACT = 0x01A2;
      const LB_GETTOPINDEX   = 0x018E;
      const LB_SETCOLUMNWIDTH = 0x0195;
      const LB_SETHORIZONTALEXTENT = 0x0194;
      const LB_GETHORIZONTALEXTENT = 0x0193;
      const LB_SETCOUNT      = 0x01A7;
      const LB_INITSTORAGE   = 0x01A8;
      const LBS_MULTIPLESEL  = 0x0008;
      const LBS_OWNERDRAWFIXED32 = 0x0010;
      const LBS_OWNERDRAWVARIABLE32 = 0x0020;
      const LBS_HASSTRINGS32 = 0x0040;
      const LBS_EXTENDEDSEL  = 0x0800;
      const LB_ERR = -1;

      if (!wnd.lbItems) { wnd.lbItems = []; wnd.lbItemData = []; }
      const isMultiSel = !!(wnd.style & (LBS_MULTIPLESEL | LBS_EXTENDEDSEL));
      if (isMultiSel && !wnd.lbSelectedIndices) wnd.lbSelectedIndices = new Set();
      const isOwnerDrawNoStrings32 = ((wnd.style & (LBS_OWNERDRAWFIXED32 | LBS_OWNERDRAWVARIABLE32)) !== 0)
        && ((wnd.style & LBS_HASSTRINGS32) === 0);

      if (message === LB_ADDSTRING) {
        if (isOwnerDrawNoStrings32) {
          wnd.lbItems!.push('');
          wnd.lbItemData!.push(lParam);
        } else {
          const text = readText(lParam);
          wnd.lbItems!.push(text);
          wnd.lbItemData!.push(0);
        }
        return wnd.lbItems!.length - 1;
      }
      if (message === LB_INSERTSTRING) {
        const idx = wParam === -1 || wParam >= wnd.lbItems!.length ? wnd.lbItems!.length : wParam;
        if (isOwnerDrawNoStrings32) {
          wnd.lbItems!.splice(idx, 0, '');
          wnd.lbItemData!.splice(idx, 0, lParam);
        } else {
          const text = readText(lParam);
          wnd.lbItems!.splice(idx, 0, text);
          wnd.lbItemData!.splice(idx, 0, 0);
        }
        return idx;
      }
      if (message === LB_DELETESTRING) {
        if (wParam >= wnd.lbItems!.length) return LB_ERR;
        wnd.lbItems!.splice(wParam, 1);
        wnd.lbItemData!.splice(wParam, 1);
        if (isMultiSel) wnd.lbSelectedIndices!.delete(wParam);
        else if (wnd.lbSelectedIndex === wParam) wnd.lbSelectedIndex = -1;
        return wnd.lbItems!.length;
      }
      if (message === LB_RESETCONTENT) {
        wnd.lbItems!.length = 0;
        wnd.lbItemData!.length = 0;
        wnd.lbSelectedIndex = -1;
        if (isMultiSel) wnd.lbSelectedIndices!.clear();
        return 0;
      }
      if (message === LB_GETCOUNT) return wnd.lbItems!.length;
      if (message === LB_GETTEXT) {
        if (wParam >= wnd.lbItems!.length) return LB_ERR;
        if (isOwnerDrawNoStrings32) {
          if (lParam) emu.memory.writeU32(lParam, wnd.lbItemData![wParam] ?? 0);
          return 4;
        }
        const text = wnd.lbItems![wParam];
        if (lParam) writeText(lParam, text);
        return lengthOf(text);
      }
      if (message === LB_GETTEXTLEN) {
        if (wParam >= wnd.lbItems!.length) return LB_ERR;
        if (isOwnerDrawNoStrings32) return 4;
        return lengthOf(wnd.lbItems![wParam]);
      }
      if (message === LB_SETCURSEL) {
        if (!isMultiSel) {
          wnd.lbSelectedIndex = (wParam === 0xFFFFFFFF || wParam === -1) ? -1 : wParam;
          return wnd.lbSelectedIndex === -1 ? LB_ERR : wnd.lbSelectedIndex;
        }
        return LB_ERR;
      }
      if (message === LB_GETCURSEL) {
        if (!isMultiSel) return wnd.lbSelectedIndex ?? -1;
        return LB_ERR;
      }
      if (message === LB_SETSEL) {
        // wParam = TRUE/FALSE, lParam = index (-1 = all)
        if (!isMultiSel) return LB_ERR;
        if ((lParam & 0xFFFFFFFF) === 0xFFFFFFFF) {
          if (wParam) for (let i = 0; i < wnd.lbItems!.length; i++) wnd.lbSelectedIndices!.add(i);
          else wnd.lbSelectedIndices!.clear();
        } else {
          if (wParam) wnd.lbSelectedIndices!.add(lParam); else wnd.lbSelectedIndices!.delete(lParam);
        }
        return 0;
      }
      if (message === LB_GETSEL) {
        if (isMultiSel) return wnd.lbSelectedIndices!.has(wParam) ? 1 : 0;
        return wParam === (wnd.lbSelectedIndex ?? -1) ? 1 : 0;
      }
      if (message === LB_GETSELCOUNT) {
        if (!isMultiSel) return LB_ERR;
        return wnd.lbSelectedIndices!.size;
      }
      if (message === LB_GETSELITEMS) {
        if (!isMultiSel) return LB_ERR;
        const maxItems = wParam;
        const buf = lParam;
        let written = 0;
        for (const idx of wnd.lbSelectedIndices!) {
          if (written >= maxItems) break;
          emu.memory.writeU32(buf + written * 4, idx);
          written++;
        }
        return written;
      }
      if (message === LB_SELITEMRANGEEX) {
        // wParam = first, lParam = last — select if first <= last, deselect if first > last
        if (!isMultiSel) return LB_ERR;
        const first = wParam, last = lParam;
        if (first <= last) {
          for (let i = first; i <= last; i++) wnd.lbSelectedIndices!.add(i);
        } else {
          for (let i = last; i <= first; i++) wnd.lbSelectedIndices!.delete(i);
        }
        return 0;
      }
      if (message === LB_GETITEMDATA) {
        if (wParam >= wnd.lbItems!.length) return LB_ERR;
        return wnd.lbItemData![wParam] || 0;
      }
      if (message === LB_SETITEMDATA) {
        if (wParam >= wnd.lbItems!.length) return LB_ERR;
        wnd.lbItemData![wParam] = lParam;
        return 0;
      }
      if (message === LB_FINDSTRING || message === LB_FINDSTRINGEXACT) {
        const search = lParam ? emu.memory.readCString(lParam).toLowerCase() : '';
        const start = wParam === -1 ? 0 : (wParam + 1) % wnd.lbItems!.length;
        const exact = message === LB_FINDSTRINGEXACT;
        for (let n = 0; n < wnd.lbItems!.length; n++) {
          const i = (start + n) % wnd.lbItems!.length;
          const text = wnd.lbItems![i].toLowerCase();
          if (exact ? text === search : text.startsWith(search)) return i;
        }
        return LB_ERR;
      }
      if (message === LB_SELECTSTRING) {
        const search = lParam ? emu.memory.readCString(lParam).toLowerCase() : '';
        const start = wParam === -1 ? 0 : (wParam + 1) % wnd.lbItems!.length;
        for (let n = 0; n < wnd.lbItems!.length; n++) {
          const i = (start + n) % wnd.lbItems!.length;
          if (wnd.lbItems![i].toLowerCase().startsWith(search)) {
            wnd.lbSelectedIndex = i;
            return i;
          }
        }
        return LB_ERR;
      }
      if (message === LB_GETITEMRECT) {
        // Write a basic RECT — approximate 16px item height
        if (lParam) {
          const itemH = listItemHeight(emu, wnd);
          emu.memory.writeU32(lParam, 0);                    // left
          emu.memory.writeU32(lParam + 4, wParam * itemH);   // top
          emu.memory.writeU32(lParam + 8, wnd.width);        // right
          emu.memory.writeU32(lParam + 12, (wParam + 1) * itemH); // bottom
        }
        return 1;
      }
      if (message === LB_SETTOPINDEX) return 0;
      if (message === LB_GETTOPINDEX) return 0;
      if (message === LB_SETITEMHEIGHT) {
        wnd.listRowHeight = lParam & 0xFFFF;
        emu.notifyControlOverlays();
        return 0;
      }
      if (message === LB_GETITEMHEIGHT) return listItemHeight(emu, wnd);
      if (message === LB_DRAWITEMS) return drawListItems(emu, wnd);
      if (message === LB_SETCOLUMNWIDTH) return 0;
      if (message === LB_SETHORIZONTALEXTENT) return 0;
      if (message === LB_GETHORIZONTALEXTENT) return 0;
      if (message === LB_SETCOUNT) {
        // Owner-data: pre-set count
        wnd.lbItems!.length = wParam;
        wnd.lbItemData!.length = wParam;
        return 0;
      }
      if (message === LB_INITSTORAGE) return 0; // hint, no-op

      const LB_GETCARETINDEX  = 0x019F;
      const LB_SETCARETINDEX  = 0x019E;
      const LB_GETANCHORINDEX = 0x019D;
      const LB_SETANCHORINDEX = 0x019C;
      const LB_ITEMFROMPOINT  = 0x01A9;
      if (message === LB_GETCARETINDEX) return wnd.lbSelectedIndex ?? 0;
      if (message === LB_SETCARETINDEX) { wnd.lbSelectedIndex = wParam; return 0; }
      if (message === LB_GETANCHORINDEX) return wnd.lbSelectedIndex ?? 0;
      if (message === LB_SETANCHORINDEX) return 0;
      if (message === LB_ITEMFROMPOINT) {
        // lParam = MAKELPARAM(x, y) — return item index from point
        const y = (lParam >> 16) & 0xFFFF;
        const itemH = listItemHeight(emu, wnd);
        const idx = Math.floor(y / itemH);
        if (idx >= 0 && idx < wnd.lbItems!.length) return idx;
        return 0x10000 | idx; // high word non-zero = outside client area
      }
    }

    // ComboBox messages
    if (cn === 'COMBOBOX') {
      const CB_ADDSTRING    = 0x0143;
      const CB_DELETESTRING = 0x0144;
      const CB_GETCOUNT     = 0x0146;
      const CB_GETCURSEL    = 0x0147;
      const CB_GETLBTEXT    = 0x0148;
      const CB_GETLBTEXTLEN = 0x0149;
      const CB_INSERTSTRING = 0x014A;
      const CB_RESETCONTENT = 0x014B;
      const CB_FINDSTRING   = 0x014C;
      const CB_SELECTSTRING = 0x014D;
      const CB_SETCURSEL    = 0x014E;
      const CB_GETITEMDATA  = 0x0150;
      const CB_SETITEMDATA  = 0x0151;
      const CB_FINDSTRINGEXACT = 0x0158;
      const CB_SETITEMHEIGHT = 0x0153;
      const CB_GETITEMHEIGHT = 0x0154;
      const CB_INITSTORAGE  = 0x0161;
      const CB_ERR = -1;

      if (!wnd.cbItems) { wnd.cbItems = []; wnd.cbItemData = []; wnd.cbSelectedIndex = -1; }

      if (message === CB_ADDSTRING) {
        const text = readText(lParam);
        wnd.cbItems!.push(text);
        wnd.cbItemData!.push(0);
        return wnd.cbItems!.length - 1;
      }
      if (message === CB_INSERTSTRING) {
        const idx = wParam === -1 || wParam >= wnd.cbItems!.length ? wnd.cbItems!.length : wParam;
        const text = readText(lParam);
        wnd.cbItems!.splice(idx, 0, text);
        wnd.cbItemData!.splice(idx, 0, 0);
        return idx;
      }
      if (message === CB_DELETESTRING) {
        if (wParam >= 0 && wParam < wnd.cbItems!.length) {
          wnd.cbItems!.splice(wParam, 1);
          wnd.cbItemData!.splice(wParam, 1);
          if (wnd.cbSelectedIndex === wParam) selectComboItem(wnd, -1);
          else if (wnd.cbSelectedIndex! > wParam) wnd.cbSelectedIndex!--;
          return wnd.cbItems!.length;
        }
        return CB_ERR;
      }
      if (message === CB_RESETCONTENT) {
        wnd.cbItems = []; wnd.cbItemData = [];
        selectComboItem(wnd, -1);
        return 0;
      }
      if (message === CB_GETCOUNT) return wnd.cbItems!.length;
      if (message === CB_GETCURSEL) return wnd.cbSelectedIndex!;
      if (message === CB_SETCURSEL) {
        const idx = wParam | 0;
        const valid = idx >= 0 && idx < wnd.cbItems!.length;
        selectComboItem(wnd, valid ? idx : -1);
        emu.notifyControlOverlays();
        return valid ? idx : CB_ERR;
      }
      if (message === CB_GETLBTEXT) {
        if (wParam >= 0 && wParam < wnd.cbItems!.length) {
          const text = wnd.cbItems![wParam];
          if (lParam) writeText(lParam, text);
          return lengthOf(text);
        }
        return CB_ERR;
      }
      if (message === CB_GETLBTEXTLEN) {
        if (wParam >= 0 && wParam < wnd.cbItems!.length) return lengthOf(wnd.cbItems![wParam]);
        return CB_ERR;
      }
      if (message === CB_FINDSTRING || message === CB_FINDSTRINGEXACT) {
        const search = lParam ? emu.memory.readCString(lParam).toLowerCase() : '';
        const start = wParam === -1 ? 0 : (wParam + 1) % wnd.cbItems!.length;
        const exact = message === CB_FINDSTRINGEXACT;
        for (let n = 0; n < wnd.cbItems!.length; n++) {
          const i = (start + n) % wnd.cbItems!.length;
          const text = wnd.cbItems![i].toLowerCase();
          if (exact ? text === search : text.startsWith(search)) return i;
        }
        return CB_ERR;
      }
      if (message === CB_SELECTSTRING) {
        const search = lParam ? emu.memory.readCString(lParam).toLowerCase() : '';
        const start = wParam === -1 ? 0 : (wParam + 1) % wnd.cbItems!.length;
        for (let n = 0; n < wnd.cbItems!.length; n++) {
          const i = (start + n) % wnd.cbItems!.length;
          if (wnd.cbItems![i].toLowerCase().startsWith(search)) {
            selectComboItem(wnd, i);
            emu.notifyControlOverlays();
            return i;
          }
        }
        return CB_ERR;
      }
      if (message === CB_GETITEMDATA) {
        if (wParam >= 0 && wParam < wnd.cbItemData!.length) return wnd.cbItemData![wParam];
        return CB_ERR;
      }
      if (message === CB_SETITEMDATA) {
        if (wParam >= 0 && wParam < wnd.cbItemData!.length) { wnd.cbItemData![wParam] = lParam; return 0; }
        return CB_ERR;
      }
      if (message === CB_SETITEMHEIGHT || message === CB_GETITEMHEIGHT) return 16;
      if (message === CB_INITSTORAGE) return 0;
    }

    // TreeView messages
    if (cn === 'SYSTREEVIEW32') {
      const TVM_INSERTITEMA = 0x1100;
      const TVM_INSERTITEMW = 0x1132;
      const TVM_SETIMAGELIST = 0x1109;
      const TVM_SETBKCOLOR = 0x111D;
      const TVM_SETTEXTCOLOR = 0x111E;
      const TVM_EXPAND = 0x1102;
      const TVM_SELECTITEM = 0x110B;
      const TVM_DELETEITEM = 0x1101;
      const TVM_GETITEMA = 0x110C;
      const TVM_GETITEMW = 0x113E;
      const TVM_SETITEMA = 0x110D;
      const TVM_SETITEMW = 0x113F;
      const TVM_GETNEXTITEM = 0x110A;
      const TVM_GETCOUNT = 0x1105;
      const TVI_ROOT = 0xFFFF0000 >>> 0;
      const TVI_FIRST = 0xFFFF0001 >>> 0;
      const TVI_LAST = 0xFFFF0002 >>> 0;

      if (!wnd.treeItems) { wnd.treeItems = new Map(); wnd.treeNextId = 1; }

      if (message === TVM_SETIMAGELIST) {
        // wParam = TVSIL_NORMAL(0) or TVSIL_STATE(2), lParam = HIMAGELIST
        const prev = wnd.treeImageList ?? 0;
        if (wParam === 0) wnd.treeImageList = lParam;
        return prev;
      }
      if (message === TVM_INSERTITEMA || message === TVM_INSERTITEMW) {
        // lParam points to TVINSERTSTRUCT: hParent(4) hInsertAfter(4) then TVITEM
        const hParent = emu.memory.readU32(lParam) >>> 0;
        const _hInsertAfter = emu.memory.readU32(lParam + 4) >>> 0;
        // TVITEM: mask(4) hItem(4) state(4) stateMask(4) pszText(4) cchTextMax(4) iImage(4) iSelectedImage(4) cChildren(4) lParam(4)
        const mask = emu.memory.readU32(lParam + 8);
        const pszText = emu.memory.readU32(lParam + 24);   // offset 8+16
        const TVIF_TEXT = 0x0001;
        const TVIF_IMAGE = 0x0002;
        const TVIF_PARAM = 0x0004;
        const TVIF_SELECTEDIMAGE = 0x0020;
        const iImage = (mask & TVIF_IMAGE) ? emu.memory.readU32(lParam + 32) : -1;
        const iSelImage = (mask & TVIF_SELECTEDIMAGE) ? emu.memory.readU32(lParam + 36) : -1;
        const itemLParam = (mask & TVIF_PARAM) ? emu.memory.readU32(lParam + 44) : 0;
        let text = '';
        if ((mask & TVIF_TEXT) && pszText && pszText !== 0xFFFFFFFF) {
          text = message === TVM_INSERTITEMA
            ? emu.memory.readCString(pszText)
            : emu.memory.readUTF16String(pszText);
        }
        const id = wnd.treeNextId!++;
        const parentId = (hParent === TVI_ROOT || hParent === 0) ? 0 : hParent;
        const item: TreeViewItem = { id, parent: parentId, text, children: [], imageIndex: iImage, selectedImageIndex: iSelImage, lParam: itemLParam };
        wnd.treeItems!.set(id, item);
        if (parentId !== 0) {
          const parentItem = wnd.treeItems!.get(parentId);
          if (parentItem) parentItem.children.push(id);
        }
        // console.log(`[TV] InsertItem id=${id} parent=${parentId} text="${text}"`);
        return id;
      }
      if (message === TVM_SETIMAGELIST) return 0;
      if (message === TVM_SETBKCOLOR) return 0;
      if (message === TVM_SETTEXTCOLOR) return 0;
      if (message === TVM_EXPAND) {
        const item = wnd.treeItems!.get(lParam);
        if (item) item.expanded = !!(wParam & 2); // TVE_EXPAND=2
        return 1;
      }
      if (message === TVM_SELECTITEM) {
        wnd.treeSelectedItem = lParam;
        return 1;
      }
      if (message === TVM_DELETEITEM) {
        if (lParam === (TVI_ROOT >>> 0) || lParam === 0) {
          wnd.treeItems!.clear();
        } else {
          wnd.treeItems!.delete(lParam);
        }
        return 1;
      }
      if (message === TVM_GETCOUNT) {
        return wnd.treeItems!.size;
      }
      if (message === TVM_GETNEXTITEM) {
        // wParam = flag, lParam = hItem
        const TVGN_ROOT = 0x0000;
        const TVGN_CHILD = 0x0004;
        const TVGN_CARET = 0x0009;
        if (wParam === TVGN_ROOT) {
          for (const [id, item] of wnd.treeItems!) {
            if (item.parent === 0) return id;
          }
          return 0;
        }
        if (wParam === TVGN_CHILD) {
          const parent = wnd.treeItems!.get(lParam);
          return parent && parent.children.length > 0 ? parent.children[0] : 0;
        }
        if (wParam === TVGN_CARET) return wnd.treeSelectedItem ?? 0;
        return 0;
      }
      // Default: return 0 for unhandled TreeView messages
      if (message >= 0x1100 && message < 0x1200) return 0;
    }

    // TabControl messages
    if (cn === 'SYSTABCONTROL32') {
      const TCM_GETIMAGELIST = 0x1302;
      const TCM_SETIMAGELIST = 0x1303;
      const TCM_GETITEMCOUNT = 0x1304;
      const TCM_GETITEMA = 0x1305;
      const TCM_SETITEMA = 0x1306;
      const TCM_INSERTITEMA = 0x1307;
      const TCM_DELETEITEM = 0x1308;
      const TCM_DELETEALLITEMS = 0x1309;
      const TCM_GETITEMRECT = 0x130A;
      const TCM_GETCURSEL = 0x130B;
      const TCM_SETCURSEL = 0x130C;
      const TCM_HITTEST = 0x130D;
      const TCM_ADJUSTRECT = 0x1328;
      const TCM_SETPADDING = 0x132B;
      const TCM_GETROWCOUNT = 0x132C;
      const TCM_GETCURFOCUS = 0x132F;
      const TCM_SETCURFOCUS = 0x1330;
      const TCM_SETMINTABWIDTH = 0x1331;
      const TCM_DESELECTALL = 0x1332;
      const TCM_SETITEMW = 0x133D;
      const TCM_INSERTITEMW = 0x133E;
      const TCM_GETITEMW = 0x133F;
      const TCIF_TEXT = 0x0001;
      // Helper: read text from TCITEM at lParam (A or W variant)
      const tcitemReadText = (wide: boolean): string => {
        const mask = emu.memory.readU32(lParam);
        if (!(mask & TCIF_TEXT)) return '';
        const pszText = emu.memory.readU32(lParam + 12);
        if (!pszText) return '';
        return wide ? emu.memory.readUTF16String(pszText) : emu.memory.readCString(pszText);
      };
      // Helper: write text into TCITEM at lParam (A or W variant)
      const tcitemWriteText = (text: string, wide: boolean): void => {
        const mask = emu.memory.readU32(lParam);
        if (!(mask & TCIF_TEXT)) return;
        const pszText = emu.memory.readU32(lParam + 12);
        const cchMax = emu.memory.readU32(lParam + 16);
        if (!pszText || !cchMax) return;
        const n = Math.min(text.length, cchMax - 1);
        if (wide) {
          for (let i = 0; i < n; i++) emu.memory.writeU16(pszText + i * 2, text.charCodeAt(i));
          emu.memory.writeU16(pszText + n * 2, 0);
        } else {
          emu.memory.writeAnsi(pszText, text, cchMax);
        }
      };

      if (message === TCM_INSERTITEMW || message === TCM_INSERTITEMA) {
        if (!wnd.tabItems) wnd.tabItems = [];
        const idx = wParam;
        const text = tcitemReadText(message === TCM_INSERTITEMW);
        const item = { text };
        if (idx >= wnd.tabItems.length) wnd.tabItems.push(item);
        else wnd.tabItems.splice(idx, 0, item);
        if (wnd.tabSelectedIndex === undefined) wnd.tabSelectedIndex = 0;
        return idx;
      }
      if (message === TCM_SETITEMA || message === TCM_SETITEMW) {
        const idx = wParam;
        if (!wnd.tabItems || idx >= wnd.tabItems.length) return 0;
        const mask = emu.memory.readU32(lParam);
        if (mask & TCIF_TEXT) wnd.tabItems[idx].text = tcitemReadText(message === TCM_SETITEMW);
        return 1;
      }
      if (message === TCM_GETITEMA || message === TCM_GETITEMW) {
        const idx = wParam;
        if (!wnd.tabItems || idx >= wnd.tabItems.length) return 0;
        tcitemWriteText(wnd.tabItems[idx].text, message === TCM_GETITEMW);
        return 1;
      }
      if (message === TCM_SETCURSEL) {
        const prev = wnd.tabSelectedIndex ?? -1;
        wnd.tabSelectedIndex = wParam;
        return prev;
      }
      if (message === TCM_GETCURSEL) {
        return wnd.tabSelectedIndex ?? -1;
      }
      if (message === TCM_GETITEMCOUNT) {
        return wnd.tabItems?.length ?? 0;
      }
      if (message === TCM_DELETEITEM) {
        const idx = wParam;
        if (wnd.tabItems && idx < wnd.tabItems.length) {
          wnd.tabItems.splice(idx, 1);
          if (wnd.tabSelectedIndex !== undefined && wnd.tabSelectedIndex >= wnd.tabItems.length) {
            wnd.tabSelectedIndex = Math.max(0, wnd.tabItems.length - 1);
          }
          return 1;
        }
        return 0;
      }
      if (message === TCM_DELETEALLITEMS) {
        wnd.tabItems = [];
        wnd.tabSelectedIndex = 0;
        return 1;
      }
      if (message === TCM_GETITEMRECT) {
        // Approximate: each tab ~80px wide, 22px tall
        const idx = wParam;
        if (lParam) {
          emu.memory.writeU32(lParam + 0, idx * 80);  // left
          emu.memory.writeU32(lParam + 4, 0);          // top
          emu.memory.writeU32(lParam + 8, (idx + 1) * 80); // right
          emu.memory.writeU32(lParam + 12, 22);        // bottom
        }
        return 1;
      }
      if (message === TCM_HITTEST) {
        // TCHITTESTINFO: POINT(8) + flags(4). Return tab index or -1
        const x = emu.memory.readI32(lParam);
        const y = emu.memory.readI32(lParam + 4);
        if (y < 0 || y >= 22 || !wnd.tabItems) return -1;
        const idx = Math.floor(x / 80);
        if (idx < 0 || idx >= wnd.tabItems.length) return -1;
        emu.memory.writeU32(lParam + 8, 0x01); // TCHT_ONITEM
        return idx;
      }
      if (message === TCM_ADJUSTRECT) {
        if (!wParam) {
          const top = emu.memory.readI32(lParam + 4);
          emu.memory.writeU32(lParam + 0, emu.memory.readI32(lParam + 0) + 2);
          emu.memory.writeU32(lParam + 4, top + 22);
          emu.memory.writeU32(lParam + 8, emu.memory.readI32(lParam + 8) - 2);
          emu.memory.writeU32(lParam + 12, emu.memory.readI32(lParam + 12) - 2);
        }
        return 0;
      }
      if (message === TCM_SETIMAGELIST) {
        const old = wnd.tabImageList ?? 0;
        wnd.tabImageList = lParam;
        return old;
      }
      if (message === TCM_GETIMAGELIST) return wnd.tabImageList ?? 0;
      if (message === TCM_GETCURFOCUS) return wnd.tabSelectedIndex ?? 0;
      if (message === TCM_SETCURFOCUS) { wnd.tabSelectedIndex = wParam; return 0; }
      if (message === TCM_GETROWCOUNT) return 1;
      if (message === TCM_SETMINTABWIDTH) return 0;
      if (message === TCM_SETPADDING) return 0;
      if (message === TCM_DESELECTALL) return 0;
      // Default for unhandled tab messages
      if (message >= 0x1300 && message < 0x1400) return 0;
    }

    if (cn === 'MSCTLS_STATUSBAR32') {
      const answer = statusBarMessage(emu, hwnd, wnd, message, wParam, lParam);
      if (answer !== null) return answer;
    }

    // RichEdit messages (EM_* for RichEdit20W)
    if (cn === 'RICHEDIT20W' || cn === 'RICHEDIT20A' || cn === 'RICHEDIT') {
      const EM_STREAMIN = 0x0449;
      const EM_STREAMOUT = 0x044A;
      const EM_SETEVENTMASK = 0x0445;
      const EM_SETBKGNDCOLOR = 0x0443;
      const EM_SETCHARFORMAT = 0x0444;
      const EM_SETPARAFORMAT = 0x0447;
      const EM_SETTYPOGRAPHYOPTIONS = 0x04CA;
      const EM_SETLANGOPTIONS = 0x0478;
      const EM_GETLANGOPTIONS = 0x0479;
      const EM_SETUNDOLIMIT = 0x0446;
      const EM_GETMODIFY = 0x00B8;
      const EM_SETMODIFY = 0x00B9;
      const EM_GETSEL = 0x00B0;
      const EM_SETSEL = 0x00B1;
      const EM_GETOPTIONS = 0x044E;
      const EM_SETOPTIONS = 0x044D;
      const EM_LIMITTEXT = 0x00C5;
      const EM_EXLIMITTEXT = 0x0435;
      const EM_HIDESELECTION = 0x043F;
      const EM_GETTEXTLENGTHEX = 0x045F;

      if (message === EM_STREAMIN) {
        // EDITSTREAM at lParam: dwCookie, dwError, pfnCallback
        // Set dwError = 0 (success)
        if (lParam) emu.memory.writeU32(lParam + 4, 0);
        return 0;
      }
      if (message === EM_STREAMOUT) {
        if (lParam) emu.memory.writeU32(lParam + 4, 0);
        return 0;
      }
      if (message === EM_SETEVENTMASK) return 0;
      if (message === EM_SETBKGNDCOLOR) return 0;
      if (message === EM_SETCHARFORMAT) return 1; // TRUE = success
      if (message === EM_SETPARAFORMAT) return 1;
      if (message === EM_SETTYPOGRAPHYOPTIONS) return 1;
      if (message === EM_SETLANGOPTIONS) return 1;
      if (message === EM_GETLANGOPTIONS) return 0;
      if (message === EM_SETUNDOLIMIT) return 100;
      if (message === EM_GETMODIFY) return 0; // not modified
      if (message === EM_SETMODIFY) return 0;
      if (message === EM_GETSEL) return 0;
      if (message === EM_SETSEL) return 0;
      if (message === EM_GETOPTIONS) return 0;
      if (message === EM_SETOPTIONS) return 0;
      if (message === EM_LIMITTEXT) return 0;
      if (message === EM_EXLIMITTEXT) return 0;
      if (message === EM_HIDESELECTION) return 0;
      if (message === EM_GETTEXTLENGTHEX) return 0;
    }

    return null; // not handled — proceed to wndProc
  };

  // Expose for the BUILTIN_WNDPROC thunk (superclassed built-in controls
  // call the original class wndProc via CallWindowProc)
  emu._handleBuiltinMessage = handleBuiltinMessage;
  /** The window procedure of a built-in control; undefined when it goes on in the program */
  const builtinWndProc = (wide: boolean) => (): number | undefined => {
    const hwnd = emu.readArg(0), message = emu.readArg(1);
    const answer = handleBuiltinMessage(hwnd, message, emu.readArg(2), emu.readArg(3), wide);
    if (answer !== null) return answer;
    // The page draws the control, so nothing is left to be painted
    const wnd = message === WM_PAINT ? emu.handles.get<WindowInfo>(hwnd) : null;
    if (wnd) validate(wnd);
    return 0;
  };
  emu._builtinWndProc = builtinWndProc;

  // Callable wndProc thunks for built-in control classes. GetClassInfo
  // returns these so a superclass's CallWindowProc reaches the built-in
  // behavior (COMBOBOX/EDIT/LISTBOX message handling) instead of a stub.
  const BUILTIN_WNDPROC_A = 0x00FE0008;
  const BUILTIN_WNDPROC_W = 0x00FE000C;
  for (const [addr, name, wide] of [[BUILTIN_WNDPROC_A, 'BUILTIN_WNDPROC_A', false], [BUILTIN_WNDPROC_W, 'BUILTIN_WNDPROC_W', true]] as const) {
    emu.thunkToApi.set(addr, { dll: 'SYSTEM', name, stackBytes: 16 });
    emu.thunkPages.add(addr >>> 12);
    emu.apiDefs.set(`SYSTEM:${name}`, {
      handler: builtinWndProc(wide),
      stackBytes: 16,
    });
  }
  emu._builtinWndProcA = BUILTIN_WNDPROC_A;
  emu._builtinWndProcW = BUILTIN_WNDPROC_W;

  // Text in a message is what the sender says it is, whichever of the two procedures the window has
  const isBuiltinProcedure = (address: number): boolean => address === emu._builtinWndProcA || address === emu._builtinWndProcW;
  const answerAsBuiltin = (hwnd: number, message: number, wParam: number, lParam: number, wide: boolean): number | undefined => {
    const answer = handleBuiltinMessage(hwnd, message, wParam, lParam, wide);
    return answer === null ? 0 : answer; // undefined: goes on in the program
  };

  /**
   * Messages that SendMessage has built-in controls answer even when the program put a procedure before theirs.
   * All others go to that procedure alone: it passes them on, and they must not take effect twice.
   */
  const answersDirectly = (message: number): boolean => message === WM_GETTEXT || message === WM_GETTEXTLENGTH
    || message === 0x00F0 || message === 0x00F1 || message === 0x0030 || message === 0x0031
    || message === 0x0172 || message === 0x0173 // STM_SETIMAGE / STM_GETIMAGE
    || (message >= 0x00B0 && message <= 0x00D5) // EM_* Edit control messages
    || (message >= 0x0180 && message <= 0x01B3) // LB_* ListBox messages
    || (message >= 0x0140 && message <= 0x0163) // CB_* ComboBox messages
    || (message >= 0x0300 && message <= 0x0303) // WM_CUT/WM_COPY/WM_PASTE/WM_CLEAR
    || message >= 0x1000; // Common control messages (ListView, TabControl, TreeView, etc.)

  user32.register('SendMessageA', 4, () => {
    const hwnd = emu.readArg(0);
    const message = emu.readArg(1);
    const wParam = emu.readArg(2);
    const lParam = emu.readArg(3);
    // Handle built-in messages for controls with wndProc: 0
    let wnd = emu.handles.get<WindowInfo>(hwnd);
    // Resolve pseudo-handles from GetDlgItem: high word = parent hwnd, low word = control ID
    let resolvedHwnd = hwnd;
    if (!wnd && hwnd > 0xFFFF) {
      const parentHwnd = (hwnd >>> 16) & 0xFFFF;
      const ctrlId = hwnd & 0xFFFF;
      for (const [h, data] of emu.handles.findByType('window')) {
        const w = data as WindowInfo;
        if (w.parent === parentHwnd && w.controlId === ctrlId) {
          wnd = w;
          resolvedHwnd = h;
          break;
        }
      }
    }
    if (!wnd) return 0;

    if (!wnd.wndProc) {
      const result = handleBuiltinMessage(resolvedHwnd, message, wParam, lParam);
      if (result !== null) return result;
      return 0; // no wndProc to call
    }

    if (answersDirectly(message)) {
      const answer = handleBuiltinMessage(resolvedHwnd, message, wParam, lParam);
      if (answer !== null) return answer;
    }

    if (isBuiltinProcedure(wnd.wndProc)) return answerAsBuiltin(resolvedHwnd, message, wParam, lParam, false);
    return emu.tailCallWndProc(wnd.wndProc, resolvedHwnd, message, wParam, lParam);
  });

  user32.register('PostQuitMessage', 1, () => {
    const exitCode = emu.readArg(0);
    console.log(`[MSG] PostQuitMessage(${exitCode})`);
    emu.postMessage(0, WM_QUIT, exitCode, 0);
    return 0;
  });

  user32.register('SendMessageW', 4, () => {
    const hwnd = emu.readArg(0);
    const message = emu.readArg(1);
    const wParam = emu.readArg(2);
    const lParam = emu.readArg(3);
    let wnd = emu.handles.get<WindowInfo>(hwnd);
    let resolvedHwnd = hwnd;
    if (!wnd && hwnd > 0xFFFF) {
      const parentHwnd = (hwnd >>> 16) & 0xFFFF;
      const ctrlId = hwnd & 0xFFFF;
      for (const [h, data] of emu.handles.findByType('window')) {
        const w = data as WindowInfo;
        if (w.parent === parentHwnd && w.controlId === ctrlId) {
          wnd = w;
          resolvedHwnd = h;
          break;
        }
      }
    }
    if (!wnd) return 0;

    // Handle WM_SETTEXT with UTF-16
    if (message === WM_SETTEXT && lParam) {
      const newTitle = emu.memory.readUTF16String(lParam);
      if (newTitle !== wnd.title) {
        wnd.title = newTitle;
        if (wnd.domInput) wnd.domInput.value = newTitle;
        if (hwnd === emu.mainWindow) emu.onWindowChange?.(wnd);
        if (wnd.parent && wnd.parent === emu.mainWindow) {
          const parentWnd = emu.handles.get<WindowInfo>(wnd.parent);
          if (parentWnd) { invalidate(parentWnd); }
        }
        emu.notifyControlOverlays();
      }
      // Forward WM_SETTEXT to custom controls so they update their internal state
      if (wnd.wndProc) {
        return emu.callWndProc(wnd.wndProc, resolvedHwnd, message, wParam, lParam);
      }
      return 1;
    }

    // Handle WM_GETTEXT with UTF-16
    if (message === WM_GETTEXT && lParam && wParam > 0) {
      const text = wnd.title || '';
      const maxChars = Math.min(text.length, (wParam >>> 0) - 1);
      for (let i = 0; i < maxChars; i++) {
        emu.memory.writeU16(lParam + i * 2, text.charCodeAt(i));
      }
      emu.memory.writeU16(lParam + maxChars * 2, 0);
      return maxChars;
    }

    if (message === WM_GETTEXTLENGTH) {
      const text = wnd.title || '';
      // For EDIT controls, return length with \r\n line endings (matching EM_GETHANDLE buffer)
      const cls = (wnd.classInfo?.baseClassName || wnd.classInfo?.className || '').toUpperCase();
      if (cls === 'EDIT') {
        return text.replace(/\r?\n/g, '\r\n').length;
      }
      return text.length;
    }

    if (!wnd.wndProc) {
      const result = handleBuiltinMessage(resolvedHwnd, message, wParam, lParam, true);
      if (result !== null) return result;
      return 0; // no wndProc to call
    }

    if (answersDirectly(message)) {
      const answer = handleBuiltinMessage(resolvedHwnd, message, wParam, lParam, true);
      if (answer !== null) return answer;
    }

    if (isBuiltinProcedure(wnd.wndProc)) return answerAsBuiltin(resolvedHwnd, message, wParam, lParam, true);
    return emu.tailCallWndProc(wnd.wndProc, resolvedHwnd, message, wParam, lParam);
  });

  // W versions are functionally identical to their A counterparts
  user32.register('GetMessageW', 4, emu.apiDefs.get('USER32.DLL:GetMessageA')?.handler!);
  user32.register('PeekMessageW', 5, emu.apiDefs.get('USER32.DLL:PeekMessageA')?.handler!);
  user32.register('DispatchMessageW', 1, emu.apiDefs.get('USER32.DLL:DispatchMessageA')?.handler!);
  user32.register('PostMessageW', 4, emu.apiDefs.get('USER32.DLL:PostMessageA')?.handler!);

  user32.register('GetMessageTime', 0, () => (Date.now() & 0xFFFFFFFF) >>> 0);

  // DDE message functions
  user32.register('ReuseDDElParam', 5, () => {
    const lParam = emu.readArg(0);
    return lParam; // just pass through
  });

  user32.register('UnpackDDElParam', 4, () => 1);

  user32.register('InSendMessage', 0, () => (emu.currentThread?.sentDepth ? 1 : 0)); // from another thread

  // SendNotifyMessageA — like SendMessage; for a window of another thread that waits, it runs there at once
  user32.register('SendNotifyMessageA', 4, () => {
    const hwnd = emu.readArg(0);
    const message = emu.readArg(1);
    const wParam = emu.readArg(2);
    const lParam = emu.readArg(3);
    if (hwnd === 0xFFFF || hwnd === 0) return 1; // HWND_BROADCAST or NULL — just succeed
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!wnd?.wndProc) return 1;
    return emu.callWndProc(wnd.wndProc, hwnd, message, wParam, lParam);
  });
  user32.register('SendNotifyMessageW', 4, emu.apiDefs.get('USER32.DLL:SendNotifyMessageA')!.handler);
}

/** Populate task/application ListView from processRegistry (for taskmgr's Applications tab) */
function updateTaskListView(emu: Emulator, mainHwnd: number): void {
  if (!emu.processRegistry) return;
  const mainWnd = emu.handles.get<WindowInfo>(mainHwnd);
  if (!mainWnd?.childList) return;

  // Find a SysListView32 whose initial text was "任务" (task list) — id=1053 in taskmgr
  let taskListHwnd = 0;
  let taskListWnd: WindowInfo | null = null;
  for (const childHwnd of mainWnd.childList) {
    const child = emu.handles.get<WindowInfo>(childHwnd);
    if (!child?.childList) continue;
    for (const grandChildHwnd of child.childList) {
      const gc = emu.handles.get<WindowInfo>(grandChildHwnd);
      if (gc && gc.classInfo?.className?.toUpperCase() === 'SYSLISTVIEW32' && gc.controlId === 1053) {
        taskListHwnd = grandChildHwnd;
        taskListWnd = gc;
        break;
      }
    }
    if (taskListHwnd) break;
  }
  if (!taskListWnd) return;

  // Get window list from registry
  const windows = emu.processRegistry.getWindowList().filter(w => w.visible && w.title);

  // Build items from windows (skip our own emulator's main window if it's taskmgr)
  if (!taskListWnd.listItems) taskListWnd.listItems = [];

  // Sync: update existing items, add new ones, remove stale ones
  const currentTitles = new Set(taskListWnd.listItems.map(i => i.text));
  const newTitles = new Set(windows.map(w => w.title));

  // Remove items no longer present
  taskListWnd.listItems = taskListWnd.listItems.filter(i => newTitles.has(i.text));

  // Add new items
  for (const w of windows) {
    if (!currentTitles.has(w.title)) {
      taskListWnd.listItems.push({
        text: w.title,
      });
    }
  }

  emu.notifyControlOverlays();
}
