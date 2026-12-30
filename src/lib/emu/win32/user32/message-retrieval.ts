import type { Emulator, WinMsg } from '../../emulator';
import type { WindowInfo } from './types';
import { drawOwnerButton, isOwnerDrawButton } from '../../emu-render';
import { emuCompleteThunk } from '../../emu-exec';
import { takePaint } from '../../update-area';
import { PM_REMOVE, WM_PAINT, WM_QUIT } from '../types';
import { runMessageHooks } from './hooks';
import { writeMsgStruct } from './_helpers';

/** How often PeekMessage finds nothing in a frame before it waits for the next one */
const MAX_IDLE_PEEKS = 64;
/** Pause of a program that polls without drawing; it may be watching the clock, so not a whole frame */
const IDLE_PEEK_MS = 2;
/** As the window of PeekMessage: only messages for no window */
const THREAD_MESSAGES = 0xFFFFFFFF;

/** GetMessage, PeekMessage and the functions that wait for a message */
export function registerMessageRetrieval(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  // Message loop
  // Synthesize WM_PAINT for windows that need repainting.
  // Throttled per tick: an app whose idle handler keeps invalidating
  // (animation busy-loop) would otherwise spin inside a single tick forever
  // — real Windows yields to the scheduler between frames; we yield via the
  // PeekMessage suspend path once the per-tick budget is used up.
  /** `peek`: only report the message, the window still has to be painted. `wants`: messages the program asks for */
  const synthesizePaint = (peek = false, wants: (hwnd: number, message: number) => boolean = () => true): { hwnd: number; message: number; wParam: number; lParam: number } | null => {
    if (emu._paintSynthBudget <= 0) return null;
    emu._paintSynthBudget--;
    // Check all windows for needsPaint flag
    for (const [handle, wnd] of emu.handles.findByType('window') as [number, WindowInfo][]) {
      if (!wnd || !wnd.needsPaint || !emu.isOwnWindow(wnd)) continue;
      if (wnd.wndProc) {
        if (peek || !wants(handle, WM_PAINT)) {
          if (wants(handle, WM_PAINT)) return { hwnd: handle, message: WM_PAINT, wParam: 0, lParam: 0 };
          continue;
        }
        takePaint(wnd);
        return { hwnd: handle, message: WM_PAINT, wParam: 0, lParam: 0 };
      }
      if (isOwnerDrawButton(wnd)) {
        wnd.needsErase = false;
        wnd.needsPaint = false;
        if (wnd.visible) drawOwnerButton(emu, wnd);
        continue;
      }
      // Built-in windows (no wndProc) with a class brush: erase background directly
      if (wnd.needsErase && wnd.classInfo.hbrBackground) {
        wnd.needsErase = false;
        wnd.needsPaint = false;
        const hdc = emu.getWindowDC(handle);
        const dc = emu.getDC(hdc);
        if (dc) {
          const brush = emu.getBrush(wnd.classInfo.hbrBackground);
          if (brush && !brush.isNull) {
            const r = brush.color & 0xFF, g = (brush.color >> 8) & 0xFF, b = (brush.color >> 16) & 0xFF;
            dc.ctx.fillStyle = `rgb(${r},${g},${b})`;
            dc.ctx.fillRect(0, 0, wnd.width, wnd.height);
            emu.syncDCToCanvas(hdc);
          }
        }
      } else {
        wnd.needsPaint = false;
      }
    }
    return null;
  };

  /** The messages that GetMessage and PeekMessage are asked for: those of a window and its children, or of the thread */
  const filter = (hwnd: number, first: number, last: number) => (target: number, message: number): boolean => {
    if ((first || last) && (message < first || message > last)) return false;
    if (!hwnd) return true;
    if (hwnd === THREAD_MESSAGES) return target === 0;
    for (let at = target; at; at = emu.handles.get<WindowInfo>(at)?.parent ?? 0) if (at === hwnd) return true;
    return false;
  };
  const take = (wants: (hwnd: number, message: number) => boolean): WinMsg | undefined => {
    const at = emu.messageQueue.findIndex(msg => msg.message === WM_QUIT || wants(msg.hwnd, msg.message));
    return at < 0 ? undefined : emu.messageQueue.splice(at, 1)[0];
  };

  user32.register('GetMessageA', 4, () => {
    const pMsg = emu.readArg(0);
    const wants = filter(emu.readArg(1), emu.readArg(2), emu.readArg(3));

    /** Take the next message that no hook keeps for itself; undefined when there is none */
    const retrieve = (): number | undefined => {
      for (let msg = take(wants); msg; msg = take(wants)) {
        writeMsgStruct(emu, pMsg, msg);
        if (runMessageHooks(emu, pMsg, msg, true)) return msg.message === WM_QUIT ? 0 : 1;
      }
      return undefined;
    };
    const stackBytes = emu._currentThunkStackBytes;
    const next = (): number | undefined => {
      if (emu.sentWaiting) return emu.runSent(next);
      const result = retrieve();
      if (result !== undefined) return result;
      // Synthesize WM_PAINT if any window needs repainting
      const paintMsg = synthesizePaint(false, wants);
      if (paintMsg) {
        writeMsgStruct(emu, pMsg, paintMsg);
        return 1;
      }
      const resume = emu.parkThen(() => { emu._onMessageAvailable = null; return next(); }, stackBytes);
      if (!resume) return emu.hooks.length ? 0 : waitInCallback();
      emu._onMessageAvailable = resume;
      return undefined;
    };

    /** Inside a synchronous callback; only a message that comes meanwhile can end this */
    const waitInCallback = (): undefined => {
      emu.waitingForMessage = true;
      const onMessage = () => {
        const msg = take(wants);
        if (!msg) { emu._onMessageAvailable = onMessage; return; } // not the one it waits for
        writeMsgStruct(emu, pMsg, msg);
        emu.waitingForMessage = false;
        emuCompleteThunk(emu, msg.message === WM_QUIT ? 0 : 1, stackBytes);
        if (emu.running && !emu.halted) {
          requestAnimationFrame(emu.tick);
        }
      };
      emu._onMessageAvailable = onMessage;
      return undefined;
    };
    return next();
  });

  let idlePeeks = 0;
  const peekMessage = (): number | undefined => {
    if (emu.sentWaiting) return emu.runSent(peekMessage);
    const pMsg = emu.readArg(0);
    const wants = filter(emu.readArg(1), emu.readArg(2), emu.readArg(3));
    const removeFlag = emu.readArg(4);

    const idx = emu.messageQueue.findIndex(msg => msg.message === WM_QUIT || wants(msg.hwnd, msg.message));
    if (idx >= 0) {
      const msg = (removeFlag & PM_REMOVE) ? emu.messageQueue.splice(idx, 1)[0] : emu.messageQueue[idx];
      writeMsgStruct(emu, pMsg, msg);
      if (runMessageHooks(emu, pMsg, msg, (removeFlag & PM_REMOVE) !== 0)) return 1;
    }

    // No matching message found — try synthesizing WM_PAINT.
    // Only at the top-level message loop (depth 0) to avoid consuming WM_PAINT
    // prematurely during init or nested WndProc calls.
    if (emu.wndProcDepth === 0) {
      const paintMsg = synthesizePaint(!(removeFlag & PM_REMOVE), wants);
      if (paintMsg) {
        writeMsgStruct(emu, pMsg, paintMsg);
        return 1;
      }
    }

    // PeekMessage is non-blocking. Only the TOP-LEVEL spin loop (wndProcDepth 0)
    // parks-and-yields so the browser can deliver events / render a frame,
    // resuming with 0. Inside a WndProc/callback (depth > 0) PeekMessage must
    // return synchronously — Windows does, and the v86 kernel can't park in a
    // nested callback (it substitutes IDOK=1, which a backlog check like
    // ssstars' `PeekMessage(WM_TIMER, PM_REMOVE)` misreads as "another timer
    // pending" and ramps its interval up forever).
    if (emu.frameYielded) {
      emu.frameYielded = false;
      idlePeeks = 0;
      return 0;
    }
    // Programs may look for messages many times before they draw; one that
    // has drawn waits for the next frame, one that has nothing to do for a moment.
    if (!emu.screenDirty && idlePeeks < MAX_IDLE_PEEKS) {
      idlePeeks++;
      return 0;
    }
    if (emu.wndProcDepth === 0) {
      const drawn = emu.screenDirty;
      emu.screenDirty = false;
      idlePeeks = 0;
      const stackBytes = emu._currentThunkStackBytes;
      emu.waitingForMessage = true;
      const waitThread = emu.currentThread;
      const resumeWith0 = emu.captureThreadResume(() => {
        emu._onMessageAvailable = null;
        emu.waitingForMessage = false;
        emuCompleteThunk(emu, 0, stackBytes);
        if (emu.running && !emu.halted) {
          requestAnimationFrame(emu.tick);
        }
      });
      emu._onMessageAvailable = resumeWith0;
      const goOn = () => {
        if ((waitThread ? waitThread._onMessageAvailable : emu._onMessageAvailable) === resumeWith0) resumeWith0();
      };
      if (drawn) requestAnimationFrame(goOn);
      else setTimeout(goOn, IDLE_PEEK_MS);
      return undefined;
    }
    return 0;
  };
  user32.register('PeekMessageA', 5, peekMessage);

  user32.register('WaitMessage', 0, () => {
    // WaitMessage blocks until a message is available.
    if (emu.messageQueue.length > 0 || emu.sentWaiting) return 1;
    // If any window needs repainting, return immediately so PeekMessage can synthesize WM_PAINT
    const mustPaint = () => [...emu.handles.findByType('window') as [number, WindowInfo][]].some(([, wnd]) => wnd?.needsPaint && wnd.wndProc && emu.isOwnWindow(wnd));
    if (mustPaint()) return 1;
    // Queue is empty — wait for a message or next frame
    const stackBytes = emu._currentThunkStackBytes;
    emu.waitingForMessage = true;
    const waitThread = emu.currentThread;
    const resumeWith1 = emu.captureThreadResume(() => {
      emu._onMessageAvailable = null;
      emu.waitingForMessage = false;
      emuCompleteThunk(emu, 1, stackBytes);
      if (emu.running && !emu.halted) {
        requestAnimationFrame(emu.tick);
      }
    });
    emu._onMessageAvailable = resumeWith1;
    const look = () => {
      if ((waitThread ? waitThread._onMessageAvailable : emu._onMessageAvailable) !== resumeWith1) return;
      if (emu.messageQueue.length || mustPaint() || !emu.running || emu.halted) resumeWith1(); else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    return undefined;
  });

  // MsgWaitForMultipleObjects: yield with timeout to let JS timers fire
  const WAIT_TIMEOUT = 0x00000102;
  user32.register('MsgWaitForMultipleObjects', 5, () => {
    const nCount = emu.readArg(0);
    // args 1-2: pHandles, fWaitAll (ignored for single-threaded)
    const dwMilliseconds = emu.readArg(3);
    // arg 4: dwWakeMask

    // If messages already queued, return immediately
    if (emu.messageQueue.length > 0 || emu.sentWaiting) {
      return nCount; // WAIT_OBJECT_0 + nCount = input available
    }

    // Check if any window needs repainting (synthesizable WM_PAINT)
    for (const [, wnd] of emu.handles.findByType('window') as [number, WindowInfo][]) {
      if (wnd && wnd.needsPaint && emu.isOwnWindow(wnd) && (wnd.wndProc || (wnd.needsErase && wnd.classInfo.hbrBackground))) {
        return nCount;
      }
    }

    if (dwMilliseconds === 0) {
      return WAIT_TIMEOUT;
    }

    // Wait for message or timeout
    const stackBytes = emu._currentThunkStackBytes;
    emu.waitingForMessage = true;
    const timerId = setTimeout(emu.captureThreadResume(() => {
      emu._onMessageAvailable = null;
      emu.waitingForMessage = false;
      emuCompleteThunk(emu, WAIT_TIMEOUT, stackBytes);
      if (emu.running && !emu.halted) {
        requestAnimationFrame(emu.tick);
      }
    }), dwMilliseconds);
    emu._onMessageAvailable = () => {
      clearTimeout(timerId);
      emu.waitingForMessage = false;
      emuCompleteThunk(emu, nCount, stackBytes);
      if (emu.running && !emu.halted) {
        requestAnimationFrame(emu.tick);
      }
    };
    return undefined;
  });

  // MsgWaitForMultipleObjectsEx(nCount, pHandles, dwMilliseconds, dwWakeMask, dwFlags) → DWORD
  user32.register('MsgWaitForMultipleObjectsEx', 5, () => {
    const nCount = emu.readArg(0);
    const dwMilliseconds = emu.readArg(2);

    if (emu.messageQueue.length > 0 || emu.sentWaiting) return nCount;
    for (const [, wnd] of emu.handles.findByType('window') as [number, WindowInfo][]) {
      if (wnd && wnd.needsPaint && emu.isOwnWindow(wnd) && (wnd.wndProc || (wnd.needsErase && wnd.classInfo.hbrBackground))) {
        return nCount;
      }
    }
    if (dwMilliseconds === 0) return WAIT_TIMEOUT;

    const stackBytes = emu._currentThunkStackBytes;
    emu.waitingForMessage = true;
    const timerId = setTimeout(emu.captureThreadResume(() => {
      emu._onMessageAvailable = null;
      emu.waitingForMessage = false;
      emuCompleteThunk(emu, WAIT_TIMEOUT, stackBytes);
      if (emu.running && !emu.halted) requestAnimationFrame(emu.tick);
    }), dwMilliseconds);
    emu._onMessageAvailable = () => {
      clearTimeout(timerId);
      emu.waitingForMessage = false;
      emuCompleteThunk(emu, nCount, stackBytes);
      if (emu.running && !emu.halted) requestAnimationFrame(emu.tick);
    };
    return undefined;
  });
}
