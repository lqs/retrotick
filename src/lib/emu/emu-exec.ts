import type { Emulator } from './emulator';
import type { KernelRuntime } from './v86/kernel-runtime';
import type { Thread } from './thread';
import { emuCompleteThunkARM } from './emu-exec-arm';
import { emuTickDos } from './emu-exec-dos';
import { emuCompleteThunk16, emuTick16 } from './emu-exec16';

// Fast zero-delay scheduler using MessageChannel (avoids setTimeout's 4ms clamping
// after 5 nested calls).
let _immedCb: (() => void) | null = null;
const _immedChan = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
if (_immedChan) { _immedChan.port1.onmessage = () => { if (_immedCb) { const cb = _immedCb; _immedCb = null; cb(); } }; }
export function scheduleImmediate(fn: () => void): void {
  if (_immedChan) { _immedCb = fn; _immedChan.port2.postMessage(null); }
  else setTimeout(fn, 0);
}

/** Finish an API call that was suspended waiting for something; the thunk's own
 *  `ret N` pops the return address and the arguments. */
export function emuCompleteThunk(emu: Emulator, retVal: number, stackBytes: number): void {
  // Invalidate stale async resume callbacks bound to this suspension
  emu.currentThread?.newSuspension();
  if (emu.isARM) emuCompleteThunkARM(emu, retVal);
  else if (emu.isNE) emuCompleteThunk16(emu, retVal, stackBytes);
  else (emu._v86Runtime as KernelRuntime).resumeParkedThunk(emu, retVal);
}

/** Call a stdcall callback with N args and return its result; `thread` runs it when it waits, else the current one */
export function emuCallCallback(emu: Emulator, addr: number, args: number[], thread: Thread | null = null): number | undefined {
  if (!addr) return 0;
  // Built-in window procedures are implemented here, no need to go through the guest
  if ((addr === emu._builtinWndProcA || addr === emu._builtinWndProcW) && emu._handleBuiltinMessage) {
    const wide = addr === emu._builtinWndProcW;
    return emu._handleBuiltinMessage(args[0], args[1], args[2], args[3], wide) ?? 0;
  }
  return (emu._v86Runtime as KernelRuntime).callRing3Callback(addr, args, emu, thread);
}

export function emuCallWndProc(emu: Emulator, wndProc: number, hwnd: number, message: number, wParam: number, lParam: number, thread: Thread | null = null): number | undefined {
  return emuCallCallback(emu, wndProc, [hwnd, message, wParam, lParam], thread);
}

/** Win16 and DOS programs run in slices; Win32 processes are driven by the kernel runtime */
export function emuTick(emu: Emulator): void {
  if (!emu.running || emu.halted) return;
  // Several ticks can be queued from different code paths
  if (emu._tickRunning) return;
  if (emu.isNE) emuTick16(emu);
  else if (emu.isDOS) emuTickDos(emu);
}

export function reportStop(emu: Emulator): void {
  if (emu.exitedNormally) {
    emu.onExit?.();
  } else if (!emu._crashFired) {
    emu._crashFired = true;
    const eip = '0x' + (emu.cpu.eip >>> 0).toString(16).padStart(8, '0');
    emu.onCrash?.(eip, emu.haltReason || 'unknown error');
  }
}
