import { takePaint } from '../../update-area';
import { translateMessage } from './translate-message';
import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import { moveBy, restoreState, saveState } from '../../window-surface';
import { IDOK, WM_COMMAND, WM_DRAWITEM, WM_PAINT, WM_QUIT } from '../types';

type DialogState = NonNullable<Emulator['dialogState']>;

/** How often a waiting dialog looks for work that is not announced by a message */
const POLL_MS = 50;

const ODT_BUTTON = 4, ODA_DRAWENTIRE = 1;
const ODS_SELECTED = 0x1, ODS_DISABLED = 0x4;
const SIZEOF_DRAWITEMSTRUCT = 48;
const BS_TYPEMASK = 0x0F, BS_OWNERDRAW = 0x0B;
const WS_DISABLED = 0x08000000;

/** Ask the dialog to draw its owner-drawn buttons */
function drawOwnerButtons(emu: Emulator, dialog: WindowInfo, onOwnCanvas: boolean): void {
  dialog._ownerDrawPending = false;
  for (const hwnd of dialog.childList ?? []) {
    const child = emu.handles.get<WindowInfo>(hwnd);
    if (!child?.visible || child.classInfo.className.toUpperCase() !== 'BUTTON') continue;
    if ((child.style & BS_TYPEMASK) !== BS_OWNERDRAW) continue;
    // Without a canvas for the dialog itself only buttons with their own can be drawn
    if (!onOwnCanvas && !child.domCanvas) continue;
    const hdc = emu.getWindowDC(child.domCanvas ? hwnd : dialog.hwnd);
    const dc = child.domCanvas ? null : emu.getDC(hdc);
    if (dc) { saveState(dc); moveBy(dc, child.x, child.y); }

    if (!emu.drawItemStructAddr) emu.drawItemStructAddr = emu.allocHeap(SIZEOF_DRAWITEMSTRUCT);
    const state = (child.style & WS_DISABLED ? ODS_DISABLED : 0) | (child._odsSelected ? ODS_SELECTED : 0);
    const controlId = child.controlId ?? 0;
    [ODT_BUTTON, controlId, 0, ODA_DRAWENTIRE, state, hwnd, hdc, 0, 0, child.width, child.height, 0]
      .forEach((value, i) => emu.memory.writeU32(emu.drawItemStructAddr + i * 4, value));
    emu.callWndProc(dialog.wndProc, dialog.hwnd, WM_DRAWITEM, controlId, emu.drawItemStructAddr);
    if (dc) restoreState(dc);
  }
}

/**
 * Message loop of a modal dialog, run as the last step of DialogBoxParam. Every window
 * procedure it calls is a tail call and every wait suspends the API call, so whatever
 * the dialog does in response (further dialogs included) can wait as well.
 */
export function runModalLoop(emu: Emulator, state: DialogState, onOwnCanvas: boolean, stackBytes: number): number | undefined {
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  const dialog = (): WindowInfo | null | undefined => emu.handles.get<WindowInfo>(state.hwnd);
  const needsDrawing = (wnd: WindowInfo | null | undefined): boolean =>
    !!wnd && ((onOwnCanvas && !!wnd.needsPaint) || !!wnd._ownerDrawPending);

  const finish = (): number => {
    emu._endDialog(state.result);
    return state.result;
  };

  const afterMessage = (message: number): number | undefined => {
    const wnd = dialog();
    if (message === WM_COMMAND && wnd && !state.ended) {
      wnd._ownerDrawPending = true;
      emu.notifyControlOverlays();
      if (state.dismissed) emu.onShowDialog?.(state.info); // the app keeps it open
    }
    if (message === WM_COMMAND) state.dismissed = false;
    return next();
  };

  const next = (): number | undefined => {
    const wnd = dialog();
    if (state.ended || !wnd) return finish();
    if (emu.sentWaiting) return emu.runSent(next);

    const msg = emu.messageQueue.shift();
    if (msg?.message === WM_QUIT) { // meant for the outer loop
      emu.messageQueue.unshift(msg);
      return finish();
    }
    if (msg) {
      translateMessage(emu, msg.hwnd, msg.message, msg.wParam, msg.lParam);
      return emu._dispatchMessage!(msg, () => afterMessage(msg.message));
    }

    if (onOwnCanvas && wnd.needsPaint) {
      takePaint(wnd);
      return emu.tailCallWndProc(wnd.wndProc, state.hwnd, WM_PAINT, 0, 0, () => {
        emu.notifyControlOverlays();
        return next();
      });
    }
    if (wnd._ownerDrawPending) drawOwnerButtons(emu, wnd, onOwnCanvas);
    if (state.ended) return finish();
    return wait();
  };

  const wait = (): number | undefined => {
    const thread = emu.currentThread;
    const resume = emu.parkThen(next, stackBytes);
    if (!resume) {
      console.warn('[DLG] modal dialog inside a callback that cannot wait');
      state.result = IDOK;
      return finish();
    }
    const wake = () => {
      if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null; }
      if (thread) thread._onMessageAvailable = null;
      state.wake = () => {};
      resume();
    };
    state.wake = wake;
    if (thread) thread._onMessageAvailable = wake;
    pollTimer = setInterval(() => {
      if ((thread?.wndProcDepth ?? 0) > 0) return;
      if (state.ended || thread?.messageQueue.length || thread?.sent.length || needsDrawing(dialog())) wake();
    }, POLL_MS);
    return undefined;
  };

  state.wake = () => {};
  return next();
}

/** Mark a modal dialog as finished; its loop then returns `result` from DialogBoxParam */
export function endModalDialog(emu: Emulator, hwnd: number, result: number): void {
  const state = [emu.dialogState, ...emu._dialogStack.map(outer => outer.dialogState)].find(s => s?.hwnd === hwnd);
  if (!state) return;
  state.result = result;
  state.ended = true;
}
