import type { Emulator } from '../../emulator';
import type { WindowInfo } from '../../win32/user32/types';
import { ansiLength, encodeMBCS } from '../../memory';
import { LMEM_MOVEABLE } from '../kernel/local-heap';

// Win16 USER module — messages of edit controls

/** undefined: the message is none of an edit control */
export function handleEditMessage16(emu: Emulator, wnd: WindowInfo, message: number, wParam: number, lParam: number): number | undefined {
  // Standard WM_ messages (same values as Win32)
  const WM_SETTEXT = 0x000C, WM_GETTEXT = 0x000D, WM_GETTEXTLENGTH = 0x000E;
  const WM_CUT = 0x0300, WM_COPY = 0x0301, WM_PASTE = 0x0302, WM_CLEAR = 0x0303;
  const WM_SETFONT = 0x0030;
  // Win16 EM_ messages start at WM_USER (0x0400), NOT at 0x00B0 like Win32!
  const EM_GETSEL = 0x0400, EM_SETSEL = 0x0401;
  const EM_GETRECT = 0x0402, EM_SETRECT = 0x0403;
  const EM_REPLACESEL = 0x0412;
  const EM_GETMODIFY = 0x0408, EM_SETMODIFY = 0x0409;
  const EM_GETLINECOUNT = 0x040A, EM_LINEINDEX = 0x040B;
  const EM_SETHANDLE = 0x040C, EM_GETHANDLE = 0x040D;
  const EM_LINELENGTH = 0x0411;
  const EM_GETLINE = 0x0414, EM_LIMITTEXT = 0x0415;
  const EM_CANUNDO = 0x0416, EM_UNDO = 0x0417;
  const EM_LINEFROMCHAR = 0x0419;

  if (message === WM_GETTEXTLENGTH) return ansiLength(wnd.title ?? '');
  if (message === WM_GETTEXT) {
    const buf = lParam;
    const maxLen = wParam;
    const text = wnd.title || '';
    return emu.memory.writeAnsi(buf, text, maxLen);
  }
  if (message === WM_SETTEXT) {
    const text = lParam ? emu.memory.readCString(lParam) : '';
    wnd.title = text;
    if (wnd.domInput) wnd.domInput.value = text;
    emu.notifyControlOverlays();
    return 1;
  }
  if (message === WM_SETFONT) return 0; // stub — HTML overlay uses CSS fonts
  // Helper: get selection (prefer live DOM, fallback to saved)
  const getSel = (): [number, number] => {
    const el = wnd.domInput;
    if (el && document.activeElement === el) {
      return [el.selectionStart ?? 0, el.selectionEnd ?? 0];
    }
    return [wnd.editSelStart ?? 0, wnd.editSelEnd ?? 0];
  };
  // Helper: set selection on DOM + save
  const setSel = (start: number, end: number) => {
    wnd.editSelStart = start;
    wnd.editSelEnd = end;
    if (wnd.domInput) {
      wnd.domInput.selectionStart = start;
      wnd.domInput.selectionEnd = end;
    }
  };

  if (message === WM_COPY || message === WM_CUT) {
    const text = wnd.title || '';
    const [start, end] = getSel();
    if (start !== end) {
      const selected = text.slice(start, end);
      try { navigator.clipboard.writeText(selected); } catch {}
      if (message === WM_CUT) {
        wnd.title = text.slice(0, start) + text.slice(end);
        if (wnd.domInput) wnd.domInput.value = wnd.title;
        setSel(start, start);
        emu.notifyControlOverlays();
      }
    }
    return 0;
  }
  if (message === WM_PASTE) {
    navigator.clipboard.readText().then((clipText) => {
      const text = wnd.title || '';
      const [start, end] = getSel();
      wnd.title = text.slice(0, start) + clipText + text.slice(end);
      if (wnd.domInput) wnd.domInput.value = wnd.title;
      const newPos = start + clipText.length;
      setSel(newPos, newPos);
      emu.notifyControlOverlays();
    }).catch(() => {});
    return 0;
  }
  if (message === WM_CLEAR) {
    const [start, end] = getSel();
    if (start !== end) {
      const text = wnd.title || '';
      wnd.title = text.slice(0, start) + text.slice(end);
      if (wnd.domInput) wnd.domInput.value = wnd.title;
      setSel(start, start);
      emu.notifyControlOverlays();
    }
    return 0;
  }
  // Win16 EM_SETSEL: wParam=0, lParam=MAKELONG(start, end)
  if (message === EM_SETSEL) {
    const textLen = (wnd.title || '').length;
    const rawStart = lParam & 0xFFFF;
    const rawEnd = (lParam >>> 16) & 0xFFFF;
    const start = rawStart === 0xFFFF ? textLen : rawStart;
    const end = rawEnd === 0xFFFF ? textLen : rawEnd;
    setSel(start, end);
    if (wnd.domInput) wnd.domInput.focus();
    return 0;
  }
  // Win16 EM_GETSEL: returns MAKELONG(start, end)
  if (message === EM_GETSEL) {
    const [start, end] = getSel();
    return ((end & 0xFFFF) << 16) | (start & 0xFFFF);
  }
  // EM_GETHANDLE: allocate local buffer with current text, return handle
  if (message === EM_GETHANDLE) {
    const text = wnd.title || '';
    const size = ansiLength(text) + 1;
    const handle = emu.localHeaps.alloc(LMEM_MOVEABLE, size);
    if (handle) {
      emu.memory.writeCString(emu.cpu.segBase(emu.cpu.ds) + emu.localHeaps.offsetOf(handle), text);
      wnd.editBufferHandle = handle;
    }
    return handle;
  }
  // EM_SETHANDLE: read text from local buffer, update edit control
  if (message === EM_SETHANDLE) {
    const handle = wParam;
    if (handle) {
      const addr = emu.cpu.segBase(emu.cpu.ds) + emu.localHeaps.offsetOf(handle);
      const text = emu.memory.readCString(addr);
      wnd.title = text;
      if (wnd.domInput) wnd.domInput.value = text;
      wnd.editBufferHandle = handle;
      emu.notifyControlOverlays();
    }
    return 0;
  }
  if (message === EM_REPLACESEL) {
    const replText = lParam ? emu.memory.readCString(lParam) : '';
    const cur = wnd.title || '';
    const [start, end] = getSel();
    wnd.title = cur.slice(0, start) + replText + cur.slice(end);
    if (wnd.domInput) wnd.domInput.value = wnd.title;
    const newPos = start + replText.length;
    setSel(newPos, newPos);
    emu.notifyControlOverlays();
    return 0;
  }
  if (message === EM_GETMODIFY) return wnd.editModified ? 1 : 0;
  if (message === EM_SETMODIFY) { wnd.editModified = !!wParam; return 0; }
  if (message === EM_GETLINECOUNT) return (wnd.title || '').split('\n').length;
  if (message === EM_LINEINDEX) {
    const line = wParam === 0xFFFF ? -1 : wParam;
    const lines = (wnd.title || '').split('\n');
    if (line === -1) {
      // Current line — use caret position
      const [pos] = getSel();
      let idx = 0;
      for (const l of lines) { if (idx + l.length + 1 > pos) return idx; idx += l.length + 1; }
      return idx;
    }
    let idx = 0;
    for (let i = 0; i < line && i < lines.length; i++) idx += lines[i].length + 1;
    return idx;
  }
  if (message === EM_LINELENGTH) {
    const charIdx = wParam;
    const text = wnd.title || '';
    let pos = 0;
    for (const line of text.split('\n')) {
      if (pos + line.length >= charIdx) return line.length;
      pos += line.length + 1;
    }
    return 0;
  }
  if (message === EM_GETLINE) {
    const lineNum = wParam;
    const buf = lParam;
    const lines = (wnd.title || '').split('\n');
    if (lineNum < lines.length) {
      const line = lines[lineNum];
      const maxLen = emu.memory.readU16(buf); // first word = buffer size
      const bytes = encodeMBCS(line).subarray(0, maxLen); // without a NUL
      emu.memory.copyFrom(buf, bytes);
      return bytes.length;
    }
    return 0;
  }
  if (message === EM_LIMITTEXT) { wnd.editLimit = wParam || 0x7FFFFFFE; return 0; }
  if (message === EM_CANUNDO) return 0;
  if (message === EM_UNDO) return 0;
  if (message === EM_LINEFROMCHAR) {
    const charIdx = wParam === 0xFFFF ? getSel()[0] : wParam;
    let pos = 0, lineNum = 0;
    for (const line of (wnd.title || '').split('\n')) {
      if (pos + line.length >= charIdx) return lineNum;
      pos += line.length + 1;
      lineNum++;
    }
    return lineNum;
  }
  if (message === EM_GETRECT || message === EM_SETRECT) return 0;
  return undefined;
}
