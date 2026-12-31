import type { Emulator, WinMsg } from '../../emulator';
import { continueWith16, emuCompleteThunk16 } from '../../emu-exec16';
import { buttonForEnter, nextTabStop } from '../../win32/user32/dialog-keys';
import { promoteShownWindow, topLevelOf } from '../../win32/user32/top-level';
import { translateMessage } from '../../win32/user32/translate-message';
import type { WindowInfo } from '../../win32/user32/types';
import {
  IDCANCEL, IDOK, VK_ESCAPE, VK_RETURN, VK_SHIFT, VK_TAB, WM_COMMAND, WM_ERASEBKGND, WM_GETDLGCODE, WM_INITDIALOG, WM_KEYDOWN, WM_PAINT, WM_QUIT, WS_DISABLED,
} from '../../win32/types';
import { destroyWindow16 } from './destroy-window';
import { defaultDialogMessage } from './dialog-messages';
import { receiverOf } from './message-receiver';
import { invalidate, takePaint } from '../../update-area';
import { eraseWithClassBrush, releaseEraseDC, startErase, windowsToPaint } from './pending-paint';

// Win16 USER module — the message loop of DialogBox.
//
// Every window procedure is called as the next thing the program does, and the loop goes on
// when that returns. So whatever a dialog does, more dialogs included, can wait as well.

interface Modal { hwnd: number; result: number; ended: boolean }

const running = new WeakMap<Emulator, Modal[]>();
/** How often a waiting dialog looks for work that no message tells of */
const POLL_MS = 15;
const DLGC_WANTTAB = 0x0002, DLGC_WANTALLKEYS = 0x0004;

/** EndDialog: the call that shows the dialog returns `result` */
export function endModalDialog16(emu: Emulator, hwnd: number, result: number): void {
  const state = running.get(emu)?.find(modal => modal.hwnd === hwnd);
  if (state) Object.assign(state, { result, ended: true });
}

/** Keys that dialogs handle themselves; true when that was one */
export function handleDialogKey(emu: Emulator, dialog: WindowInfo, { hwnd, message, wParam }: WinMsg): boolean {
  if (message !== WM_KEYDOWN || ![VK_TAB, VK_RETURN, VK_ESCAPE].includes(wParam)) return false;
  const target = emu.handles.get<WindowInfo>(hwnd);
  if (target?.wndProc && target !== dialog) {
    const wants = emu.callWndProc16(target.wndProc, hwnd, WM_GETDLGCODE, wParam, 0) ?? 0;
    if (wants & DLGC_WANTALLKEYS || (wParam === VK_TAB && wants & DLGC_WANTTAB)) return false;
  }
  if (wParam === VK_TAB) {
    focus(emu, nextTabStop(emu, dialog.hwnd, hwnd, emu.isKeyDown(VK_SHIFT)));
    return true;
  }
  const button = wParam === VK_RETURN ? buttonForEnter(emu, dialog, target) : emu.handles.get<WindowInfo>(dialog.children?.get(IDCANCEL) ?? 0);
  if (button && button.style & WS_DISABLED) return true;
  emu.postMessage(dialog.hwnd, WM_COMMAND, button?.controlId ?? (wParam === VK_RETURN ? IDOK : IDCANCEL), button?.hwnd ?? 0);
  return true;
}

function focus(emu: Emulator, hwnd: number): void {
  if (!hwnd) return;
  emu.focusedWindow = hwnd;
  emu.handles.get<WindowInfo>(hwnd)?.domInput?.focus();
}

/** Shows a dialog whose windows exist already; the result is that of the API call, undefined while it runs */
export function runModalDialog16(emu: Emulator, dialog: WindowInfo, parameter: number): number | undefined {
  const { hwnd } = dialog, state: Modal = { hwnd, result: 0, ended: false }, stackBytes = emu._currentThunkStackBytes;
  const modals = running.get(emu) ?? [], owner = topLevelOf(emu, dialog.parent), focusBefore = emu.focusedWindow;
  running.set(emu, modals);
  modals.push(state);
  let disabledOwner = false;

  const call = (proc: number, { hwnd: target, message, wParam, lParam }: WinMsg, after: (result: number) => number | undefined): undefined =>
    continueWith16(emu, proc, [target, message, wParam, lParam], stackBytes, after);
  const isDialog = (wnd: WindowInfo): boolean => !!wnd.dlgProc && wnd.dlgProc === wnd.wndProc;
  /** Send a message to a window, then go on */
  const send = (wnd: WindowInfo, proc: number, message: WinMsg, after = next): undefined => call(proc, message, result => {
    if (isDialog(wnd) && proc === wnd.wndProc && !(result & 0xFFFF)) defaultDialogMessage(emu, message.hwnd, message.message, message.wParam);
    return after();
  });

  const show = (chooseFocus: number): number | undefined => {
    if (state.ended || emu.handles.get<WindowInfo>(hwnd) !== dialog) return finish();
    if (owner && !(owner.style & WS_DISABLED)) {
      owner.style |= WS_DISABLED;
      disabledOwner = true;
    }
    dialog.visible = true;
    invalidate(dialog, null, true);
    promoteShownWindow(emu, hwnd, dialog);
    if (hwnd === emu.mainWindow) emu.onWindowChange?.(dialog);
    if (chooseFocus & 0xFFFF) emu.focusedWindow = nextTabStop(emu, hwnd, 0, false) || hwnd;
    emu.notifyControlOverlays();
    return next();
  };

  const finish = (): number => {
    modals.splice(modals.indexOf(state), 1);
    if (owner && disabledOwner) owner.style &= ~WS_DISABLED;
    destroyWindow16(emu, hwnd);
    emu.focusedWindow = emu.handles.getType(focusBefore) === 'window' ? focusBefore : 0;
    emu.notifyControlOverlays();
    return state.result;
  };

  const next = (): number | undefined => {
    while (!state.ended && emu.handles.get<WindowInfo>(hwnd) === dialog && !emu.halted) {
      const message = emu.messageQueue.shift();
      if (message?.message === WM_QUIT) { // meant for the loop of the program
        emu.messageQueue.unshift(message);
        return finish();
      }
      if (message) {
        if (topLevelOf(emu, message.hwnd) === dialog && handleDialogKey(emu, dialog, message)) continue;
        translateMessage(emu, message.hwnd, message.message, message.wParam, message.lParam);
        const receiver = receiverOf(emu, message), wnd = receiver && emu.handles.get<WindowInfo>(receiver.message.hwnd);
        if (!receiver) continue;
        return wnd ? send(wnd, receiver.proc, receiver.message) : call(receiver.proc, receiver.message, next);
      }
      const { value: waiting } = windowsToPaint(emu).next();
      if (!waiting) return wait();
      const [target, wnd] = waiting;
      if (!wnd.wndProc) eraseWithClassBrush(emu, target, wnd);
      else if (wnd.needsErase) {
        const hdc = startErase(emu, target, wnd);
        return send(wnd, wnd.wndProc, { hwnd: target, message: WM_ERASEBKGND, wParam: hdc, lParam: 0 }, () => {
          releaseEraseDC(emu);
          return next();
        });
      } else {
        takePaint(wnd);
        return send(wnd, wnd.wndProc, { hwnd: target, message: WM_PAINT, wParam: 0, lParam: 0 });
      }
    }
    return finish();
  };

  const wait = (): undefined => {
    let waiting = true;
    const wake = () => {
      if (!waiting) return;
      waiting = false;
      clearInterval(poll);
      emu._onMessageAvailable = null;
      emu.waitingForMessage = false;
      const result = next();
      if (result !== undefined) emuCompleteThunk16(emu, result, stackBytes);
      if (emu.running && !emu.halted && !emu.waitingForMessage) requestAnimationFrame(emu.tick);
    };
    const poll = setInterval(() => {
      if (!emu.running || emu.halted) clearInterval(poll);
      else if (state.ended || emu.messageQueue.length || !windowsToPaint(emu).next().done || emu.handles.get<WindowInfo>(hwnd) !== dialog) wake();
    }, POLL_MS);
    emu.waitingForMessage = true;
    emu._onMessageAvailable = () => queueMicrotask(wake);
  };

  return dialog.dlgProc
    ? call(dialog.dlgProc, { hwnd, message: WM_INITDIALOG, wParam: nextTabStop(emu, hwnd, 0, false), lParam: parameter }, show)
    : show(1);
}
