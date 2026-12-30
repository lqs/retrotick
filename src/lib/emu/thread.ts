import type { Emulator, WinMsg } from './emulator';

/** A Win16 window procedure call whose API was suspended before it finished */
export interface WndProcFrame {
  savedEBX: number; savedEBP: number; savedESI: number; savedEDI: number;
  savedDS?: number; savedSP?: number;
  outerStackBytes: number;
  outerCompleter: (emu: Emulator, retVal: number, stackBytes: number) => void;
  outerReturnValue?: number;
}

/** A message that waits for the thread of its window; the sender goes on after `reply` */
export interface SentMessage { wndProc: number; args: [number, number, number, number]; reply: (ret: number) => void }

/** Message and wait state of one guest thread; its registers belong to the CPU backend */
let lastSuspension = 0;

export class Thread {
  /** Messages that other threads sent to windows of this one, and the way to tell it when it waits */
  sent: SentMessage[] = [];
  wakeForSent: (() => void) | null = null;
  /** How many of them it is handling */
  sentDepth = 0;
  messageQueue: WinMsg[] = [];
  waitingForMessage = false;
  _onMessageAvailable: (() => void) | null = null;
  // Number of the current suspension — a new one every time a suspended thunk completes.
  // Async resume callbacks capture this; a mismatch means the suspension they
  // belong to is gone (already resumed or superseded) and they must not fire.
  suspendSeq = 0;
  newSuspension(): void { this.suspendSeq = ++lastSuspension; }
  /** A synchronous callback may run on top of a call that waits; its own waits are separate. Returns how to end it */
  beginCallback(): () => void {
    const { suspendSeq, waitingForMessage, _onMessageAvailable, wakeForSent } = this;
    this.newSuspension();
    this.waitingForMessage = false;
    this._onMessageAvailable = this.wakeForSent = null;
    return () => Object.assign(this, { suspendSeq, waitingForMessage, _onMessageAvailable, wakeForSent });
  }

  wndProcDepth = 0;
  wndProcResult = 0;
  _wndProcFrames: WndProcFrame[] = [];
  _wndProcSetupPending = false;
  _currentThunkStackBytes = 0;

  constructor(readonly id: number) {}
}
