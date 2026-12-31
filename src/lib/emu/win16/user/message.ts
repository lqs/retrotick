import { invalidate } from '../../update-area';
import { destroyWindow16 } from './destroy-window';
import { dispatchToDialog } from './dialog-messages';
import { receiverOf } from './message-receiver';
import { releaseEraseDC, takePaintMessage, writeMessage, windowsToPaint } from './pending-paint';
import type { Emulator, Win16Module } from '../../emulator';
import type { WindowInfo } from '../../win32/user32/types';
import type { Win16UserHelpers } from './index';
import { handleTextMessage16, sendToSystemClass, systemClassEntries } from './system-classes';
import { emuCompleteThunk16 } from '../../emu-exec16';
import { getClientSize } from '../../win32/user32/_helpers';
import { PM_REMOVE, WM_PAINT, WM_QUIT, WM_SETCURSOR, WM_SIZE, WS_CHILD } from '../../win32/types';
import { cursorPosition, cursorParent, setClassCursor } from '../../win32/user32/cursor';
import { translateMessage } from '../../win32/user32/translate-message';

// Win16 USER module — Message loop & dispatch

/** Whether a message is for a window or one of its children; without a window all are wanted */
function isFor(emu: Emulator, hwnd: number, wanted: number): boolean {
  for (let cur = hwnd; wanted && cur !== wanted;) {
    const wnd = emu.handles.get<WindowInfo>(cur);
    if (!wnd || !(wnd.style & WS_CHILD)) return false;
    cur = wnd.parent;
  }
  return true;
}

export function registerWin16UserMessage(emu: Emulator, user: Win16Module, h: Win16UserHelpers): void {
  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 107: DefWindowProc(hWnd, msg, wParam, lParam_long) — 10 bytes (2+2+2+4)
  // ───────────────────────────────────────────────────────────────────────────
  const defWindowProc = (hWnd: number, msg: number, wParam: number, lParam: number): number => {
    const WM_CLOSE = 0x0010;
    const WM_SYSCOMMAND = 0x0112;
    const SC_CLOSE = 0xF060;

    const WM_NCCREATE = 0x0081;
    if (msg === WM_NCCREATE) {
      const wnd = emu.handles.get<WindowInfo>(hWnd);
      if (wnd) {
        // Initialize scroll bars if window has WS_HSCROLL or WS_VSCROLL
        const WS_HSCROLL = 0x00100000;
        const WS_VSCROLL = 0x00200000;
        if (wnd.style & (WS_HSCROLL | WS_VSCROLL)) {
          wnd.scrollInfo = [
            { min: 0, max: 100, pos: 0, page: 0 }, // SB_HORZ
            { min: 0, max: 100, pos: 0, page: 0 }, // SB_VERT
          ];
        }
        // Set window text from CREATESTRUCT.lpszName if lParam is valid
        if (lParam) {
          // Win16 CREATESTRUCT: lpszName is a far pointer at offset +22
          const lpszName = emu.memory.readU32(lParam + 22);
          if (lpszName) {
            const seg = (lpszName >>> 16) & 0xFFFF;
            const off = lpszName & 0xFFFF;
            const base = emu.cpu.segBases.get(seg);
            if (base !== undefined) {
              const text = emu.memory.readCString(base + off);
              if (text) wnd.title = text;
            }
          }
        }
      }
      return 1;
    }

    if (msg === WM_SYSCOMMAND) {
      if ((wParam & 0xFFF0) === SC_CLOSE) {
        emu.postMessage(hWnd, WM_CLOSE, 0, 0);
      }
      return 0;
    }
    if (msg === WM_CLOSE) {
      destroyWindow16(emu, hWnd);
      return 0;
    }
    if (msg === WM_SETCURSOR) {
      const parent = cursorParent(emu, hWnd);
      const handled = parent && emu.callWndProc16(parent.wndProc, parent.hwnd, msg, wParam, lParam);
      return handled ? 1 : setClassCursor(emu, wParam, lParam);
    }
    // WM_ERASEBKGND (0x14): fill window background with class brush
    if (msg === 0x14) {
      const wnd = emu.handles.get<WindowInfo>(hWnd);
      if (wnd && wnd.classInfo) {
        const hBrush = wnd.classInfo.hbrBackground;
        if (hBrush) {
          const hdc = wParam;
          const dc = emu.getDC(hdc);
          if (dc) {
            const brush = emu.getBrush(hBrush);
            if (brush && !brush.isNull) {
              const r = brush.color & 0xFF, g = (brush.color >> 8) & 0xFF, b = (brush.color >> 16) & 0xFF;
              dc.ctx.fillStyle = `rgb(${r},${g},${b})`;
              dc.ctx.fillRect(0, 0, dc.canvas.width, dc.canvas.height);
              emu.syncDCToCanvas(hdc);
            }
          }
        }
      }
      return 1;
    }
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    return (wnd && handleTextMessage16(emu, wnd, msg, wParam, lParam)) ?? 0;
  };
  user.register('DefWindowProc', 10, () => {
    const [hWnd, msg, wParam, lParam] = emu.readPascalArgs16([2, 2, 2, 4]);
    return defWindowProc(hWnd, msg, wParam, lParam);
  }, 107);

  // The procedures of the system classes, called by a program that has put its own in front of one
  for (const entry of systemClassEntries) emu.thunkToApi.set(entry, { dll: 'SYSTEM', name: 'CLASS_PROC', stackBytes: 10 });
  emu.apiDefs.set('SYSTEM:CLASS_PROC', { stackBytes: 10, handler: () => {
    const [hWnd, msg, wParam, lParam] = emu.readPascalArgs16([2, 2, 2, 4]);
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    return (wnd && sendToSystemClass(emu, hWnd, wnd, msg, wParam, lParam)) ?? defWindowProc(hWnd, msg, wParam, lParam);
  } });

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 108: GetMessage(lpMsg_segptr, hWnd, wMsgFilterMin, wMsgFilterMax) — 10 bytes (4+2+2+2)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('GetMessage', 10, () => {
    const [lpMsg, hWnd, wMsgFilterMin, wMsgFilterMax] = emu.readPascalArgs16([4, 2, 2, 2]);
    releaseEraseDC(emu);
    // Synthesize WM_SIZE from pending resize (set by applyCanvasToEmu during drag).
    // Checked before the queue so the latest size is always used, and WM_PAINT
    // can follow in the same tick (no queue flooding).
    if (emu._pendingResizeLParam !== null && emu.mainWindow) {
      const lParam = emu._pendingResizeLParam;
      emu._pendingResizeLParam = null;
      // Drain any queued WM_SIZE for mainWindow to prevent duplicates
      const q = emu.messageQueue;
      for (let i = q.length - 1; i >= 0; i--) {
        if (q[i].hwnd === emu.mainWindow && q[i].message === 0x0005) {
          q.splice(i, 1);
        }
      }
      writeMessage(emu, lpMsg, { hwnd: emu.mainWindow, message: WM_SIZE, wParam: 0, lParam });
      return 1;
    }
    const unfiltered = !wMsgFilterMin && !wMsgFilterMax;
    const wanted = (message: number) => unfiltered || (message >= wMsgFilterMin && message <= wMsgFilterMax);
    const takeQueued = (): number | null => {
      const index = emu.messageQueue.findIndex(({ hwnd, message }) => message === WM_QUIT || (wanted(message) && isFor(emu, hwnd, hWnd)));
      if (index < 0) return null;
      const [msg] = emu.messageQueue.splice(index, 1);
      writeMessage(emu, lpMsg, msg);
      return msg.message === WM_QUIT ? 0 : 1;
    };
    const queued = takeQueued();
    if (queued !== null) return queued;
    if (wanted(WM_PAINT) && takePaintMessage(emu, lpMsg, true)) return 1;
    // No messages — wait for one
    const stackBytes = emu._currentThunkStackBytes;
    emu.waitingForMessage = true;
    const goOn = () => {
      const result = takeQueued();
      if (result === null) { emu._onMessageAvailable = goOn; return; }
      emu.waitingForMessage = false;
      emuCompleteThunk16(emu, result, stackBytes);
      if (emu.running && !emu.halted) {
        requestAnimationFrame(emu.tick);
      }
    };
    emu._onMessageAvailable = goOn;
    return undefined;
  }, 108);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 109: PeekMessage(lpMsg_ptr, hWnd, wMsgFilterMin, wMsgFilterMax, wRemoveMsg) — 12 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('PeekMessage', 12, () => {
    const [lpMsg, hWnd, wMsgFilterMin, wMsgFilterMax, wRemoveMsg] = emu.readPascalArgs16([4, 2, 2, 2, 2]);
    releaseEraseDC(emu);

    const remove = (wRemoveMsg & PM_REMOVE) !== 0, unfiltered = !wMsgFilterMin && !wMsgFilterMax;
    const wanted = (message: number) => unfiltered || (message >= wMsgFilterMin && message <= wMsgFilterMax);
    const index = emu.messageQueue.findIndex(({ hwnd, message }) => message === WM_QUIT || (wanted(message) && isFor(emu, hwnd, hWnd)));
    if (index >= 0) {
      const msg = emu.messageQueue[index];
      if (remove) emu.messageQueue.splice(index, 1);
      writeMessage(emu, lpMsg, msg);
      return 1;
    }
    if (emu.wndProcDepth === 0 && wanted(WM_PAINT) && takePaintMessage(emu, lpMsg, remove)) return 1;
    if (emu.wndProcDepth > 0) {
      const stackBytes = emu._currentThunkStackBytes;
      emu.waitingForMessage = true;
      const resumeWith0 = () => {
        emu._onMessageAvailable = null;
        emu.waitingForMessage = false;
        emuCompleteThunk16(emu, 0, stackBytes);
        if (emu.running && !emu.halted) {
          requestAnimationFrame(emu.tick);
        }
      };
      emu._onMessageAvailable = resumeWith0;
      requestAnimationFrame(() => {
        if (emu._onMessageAvailable === resumeWith0) resumeWith0();
      });
      return undefined;
    }
    emu.idlePolls++;
    return 0;
  }, 109);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 112: WaitMessage() — 0 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('WaitMessage', 0, () => {
    const painting = !windowsToPaint(emu).next().done;
    // Nothing can wait inside a window procedure; the PeekMessage that follows gives up the time
    if (emu.messageQueue.length || painting || emu._pendingResizeLParam !== null || emu.wndProcDepth) return 1;
    const stackBytes = emu._currentThunkStackBytes;
    emu.waitingForMessage = true;
    emu._onMessageAvailable = () => {
      emu.waitingForMessage = false;
      emuCompleteThunk16(emu, 1, stackBytes);
      if (emu.running && !emu.halted) requestAnimationFrame(emu.tick);
    };
    return undefined;
  }, 112);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 110: PostMessage(hWnd, msg, wParam, lParam_long) — 10 bytes (2+2+2+4)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('PostMessage', 10, () => {
    const [hWnd, msg, wParam, lParam] = emu.readPascalArgs16([2, 2, 2, 4]);
    emu.postMessage(hWnd, msg, wParam, lParam);
    return 1;
  }, 110);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 111: SendMessage(hWnd, msg, wParam, lParam_long) — 10 bytes (2+2+2+4)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('SendMessage', 10, () => {
    const [hWnd, message, wParam, lParam] = emu.readPascalArgs16([2, 2, 2, 4]);
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    // Intercept statusbar messages BEFORE x86 wndProc to capture text for DOM overlay
    if (wnd?.wndProc) {
      const ucnPre = wnd.classInfo?.className?.toUpperCase();
      if (ucnPre === 'MSCTLS_STATUSBAR' || ucnPre === 'MSCTLS_STATUSBAR32') {
        const SB_SETTEXT = 0x0401, SB_SETPARTS = 0x0404;
        if (message === SB_SETTEXT) {
          const part = wParam & 0xFF;
          if (!wnd.statusTexts) wnd.statusTexts = [];
          const addr = emu.resolveFarPtr(lParam);
          wnd.statusTexts[part] = addr ? emu.memory.readCString(addr) : '';
        } else if (message === SB_SETPARTS) {
          wnd.statusParts = [];
          const addr = emu.resolveFarPtr(lParam);
          for (let i = 0; i < wParam; i++) {
            wnd.statusParts.push(emu.memory.readI16(addr + i * 2));
          }
          if (!wnd.statusTexts) wnd.statusTexts = [];
        }
      }
    }
    // Track TB_CHECKBUTTON for toolbar windows
    const TB_CHECKBUTTON = 0x0402;
    if (wnd?.wndProc && wnd.classInfo?.className?.toUpperCase() === 'TOOLBARWINDOW') {
      if (message === TB_CHECKBUTTON) {
        if (!wnd.toolbarChecked) wnd.toolbarChecked = new Set();
        if (lParam) wnd.toolbarChecked.add(wParam);
        else wnd.toolbarChecked.delete(wParam);
        // Force main window repaint so renderChildControls re-renders the
        // toolbar through the same code path as the initial startup rendering
        if (emu.mainWindow) {
          const mainWnd = emu.handles.get<WindowInfo>(emu.mainWindow);
          if (mainWnd) invalidate(mainWnd);
        }
      }
    }
    if (wnd?.wndProc) {
      // CCS controls (toolbar/statusbar): reposition BEFORE calling the x86 wndProc
      // so that GetWindowRect returns the correct position during WM_SIZE processing.
      // The controls start at (-100,-100) and rely on WM_SIZE to dock them.
      const WM_SIZE = 0x0005;
      if (message === WM_SIZE && wnd.parent) {
        const ucn = wnd.classInfo?.className?.toUpperCase();
        if (ucn === 'TOOLBARWINDOW' || ucn === 'MSCTLS_STATUSBAR') {
          const parent = emu.handles.get<WindowInfo>(wnd.parent);
          if (parent) {
            let parentCW: number, parentCH: number;
            if (wnd.parent === emu.mainWindow && emu.canvas) {
              parentCW = emu.canvas.width;
              parentCH = emu.canvas.height;
            } else {
              const cs = getClientSize(parent.style, !!parent.hMenu, parent.width, parent.height, true);
              parentCW = cs.cw; parentCH = cs.ch;
            }
            if (ucn === 'TOOLBARWINDOW') {
              // CCS_TOP: dock to top of parent, full width
              wnd.x = 0; wnd.y = 0;
              wnd.width = parentCW;
              // Wine's CreateToolbar sends TB_SETBITMAPSIZE(16,16) before the
              // toolbar processes WM_SIZE. Without this, the x86 COMMCTRL uses
              // the full bitmap pixel height (multi-state rows) instead of a
              // single button image height, producing an oversized toolbar.
              const TB_SETBITMAPSIZE = 0x0420;
              if (!(wnd as any)._tbBitmapSizeSet && wnd.wndProc) {
                (wnd as any)._tbBitmapSizeSet = true;
                emu.callWndProc16(wnd.wndProc, hWnd, TB_SETBITMAPSIZE, 0, (16 << 16) | 16);
              }
            } else {
              // Statusbar: dock to bottom of parent, full width
              // Don't override height — let x86 code compute it
              wnd.x = 0; wnd.y = parentCH - wnd.height;
              wnd.width = parentCW;
            }
          }
        }
      }
      const result = emu.callWndProc16(wnd.wndProc, hWnd, message, wParam, lParam);
      // CCS controls: re-fix position AFTER the wndProc in case x86 code overrode it
      // via SetWindowPos. Keep the height the x86 code set, but enforce x/y/width.
      if (message === WM_SIZE && wnd.parent) {
        const ucn = wnd.classInfo?.className?.toUpperCase();
        if (ucn === 'TOOLBARWINDOW' || ucn === 'MSCTLS_STATUSBAR') {
          const parent = emu.handles.get<WindowInfo>(wnd.parent);
          if (parent) {
            let parentCW: number, parentCH: number;
            if (wnd.parent === emu.mainWindow && emu.canvas) {
              parentCW = emu.canvas.width;
              parentCH = emu.canvas.height;
            } else {
              const cs = getClientSize(parent.style, !!parent.hMenu, parent.width, parent.height, true);
              parentCW = cs.cw; parentCH = cs.ch;
            }
            if (ucn === 'TOOLBARWINDOW') {
              wnd.x = 0; wnd.y = 0;
              wnd.width = parentCW;
              // Safety net: cap toolbar height if x86 COMMCTRL still computes an
              // oversized value. With TB_SETBITMAPSIZE sent before WM_SIZE, this
              // should no longer trigger for standard toolbar bitmaps.
              if (wnd.height > 30) wnd.height = 27;
            } else {
              // Statusbar: the x86 COMMCTRL computes height using GetWindowRect
              // instead of GetClientRect(parent) / internal WND struct rcClient.
              // This causes a feedback loop (height grows: 10→26→39) because
              // SetWindowPos applies new sizes that GetWindowRect reflects back.
              // Recompute correct height using Wine's formula:
              //   max(tmHeight + margin + 2*SM_CYBORDER, minHeight) + verticalBorder
              // tmHeight=13 (default font), margin=2 (no internal leading),
              // SM_CYBORDER=1, verticalBorder≈2 (3D sunken border)
              const SM_CYBORDER = 1;
              const tmHeight = 13; // default system font
              const margin = 2;    // tmInternalLeading == 0 → default 2
              const verticalBorder = 2;
              const correctHeight = tmHeight + margin + 2 * SM_CYBORDER + verticalBorder;
              wnd.height = correctHeight;
              wnd.x = 0; wnd.y = parentCH - wnd.height;
              wnd.width = parentCW;
            }
          }
        }
      }
      return result;
    }
    return (wnd && sendToSystemClass(emu, hWnd, wnd, message, wParam, lParam)) ?? 0;
  }, 111);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 113: TranslateMessage(lpMsg_ptr) — 4 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('TranslateMessage', 4, () => {
    const lpMsg = h.readFarPtr(0);
    const [hwnd, message, wParam] = [0, 2, 4].map(offset => emu.memory.readU16(lpMsg + offset));
    return translateMessage(emu, hwnd, message, wParam, emu.memory.readU32(lpMsg + 6));
  }, 113);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 114: DispatchMessage(lpMsg_ptr) — 4 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('DispatchMessage', 4, () => {
    const lpMsg = h.readFarPtr(0);
    const hWnd = emu.memory.readU16(lpMsg);
    const message = emu.memory.readU16(lpMsg + 2);
    const wParam = emu.memory.readU16(lpMsg + 4);
    const lParam = emu.memory.readU32(lpMsg + 6);

    if (message === 0x0111) {
      // Standard edit menu command IDs (WM_CUT=0x300..WM_CLEAR=0x303) — relay to focused EDIT child
      if (wParam >= 0x0300 && wParam <= 0x0304 && lParam === 0) {
        const focusHwnd = emu.focusedWindow;
        if (focusHwnd) {
          const fw = emu.handles.get<WindowInfo>(focusHwnd);
          if (fw && !fw.wndProc && fw.classInfo?.className?.toUpperCase() === 'EDIT' && fw.domInput) {
            const el = fw.domInput;
            const start = el.selectionStart ?? fw.editSelStart ?? 0;
            const end = el.selectionEnd ?? fw.editSelEnd ?? 0;
            const text = fw.title || '';
            if (wParam === 0x0301 || wParam === 0x0300) { // WM_COPY / WM_CUT
              if (start !== end) {
                try { navigator.clipboard.writeText(text.slice(start, end)); } catch {}
                if (wParam === 0x0300) { // WM_CUT
                  fw.title = text.slice(0, start) + text.slice(end);
                  el.value = fw.title;
                  el.selectionStart = el.selectionEnd = start;
                  fw.editSelStart = fw.editSelEnd = start;
                  emu.notifyControlOverlays();
                }
              }
            } else if (wParam === 0x0302) { // WM_PASTE
              navigator.clipboard.readText().then((clip) => {
                fw.title = text.slice(0, start) + clip + text.slice(end);
                el.value = fw.title;
                const np = start + clip.length;
                el.selectionStart = el.selectionEnd = np;
                fw.editSelStart = fw.editSelEnd = np;
                emu.notifyControlOverlays();
              }).catch(() => {});
            } else if (wParam === 0x0303) { // WM_CLEAR
              if (start !== end) {
                fw.title = text.slice(0, start) + text.slice(end);
                el.value = fw.title;
                el.selectionStart = el.selectionEnd = start;
                fw.editSelStart = fw.editSelEnd = start;
                emu.notifyControlOverlays();
              }
            } else if (wParam === 0x0304) { // WM_UNDO
              el.focus();
              document.execCommand('undo');
              // Sync DOM state back to emulator
              fw.title = el.value;
              fw.editSelStart = el.selectionStart ?? 0;
              fw.editSelEnd = el.selectionEnd ?? 0;
              emu.notifyControlOverlays();
            }
          }
        }
      }
    }
    const receiver = receiverOf(emu, { hwnd: hWnd, message, wParam, lParam });
    if (!receiver) return 0;
    const { proc, message: to } = receiver, wnd = emu.handles.get<WindowInfo>(to.hwnd);
    if (wnd?.dlgProc && wnd.dlgProc === proc) return dispatchToDialog(emu, wnd, to.hwnd, to.message, to.wParam, to.lParam);
    return emu.tailCallWndProc16(proc, to.hwnd, to.message, to.wParam, to.lParam);
  }, 114);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 118: RegisterWindowMessage(lpString_ptr) — 4 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('RegisterWindowMessage', 4, () => emu.session.messageNumber(emu.memory.readCString(emu.readArg16DWord(0))), 118);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 119: GetMessagePos() — 0 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('GetMessagePos', 0, () => {
    const { x, y } = cursorPosition(emu, h.clientOrigin);
    return ((y << 16) | (x & 0xFFFF)) >>> 0;
  }, 119);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 120: GetMessageTime() — 0 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('GetMessageTime', 0, () => Date.now() & 0xFFFFFFFF, 120);
}
