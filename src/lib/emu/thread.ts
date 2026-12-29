import type { Emulator, WinMsg } from './emulator';

/** A Win16 window procedure call whose API was suspended before it finished */
export interface WndProcFrame {
  savedEBX: number; savedEBP: number; savedESI: number; savedEDI: number;
  savedDS?: number; savedSP?: number;
  outerStackBytes: number;
  outerCompleter: (emu: Emulator, retVal: number, stackBytes: number) => void;
  outerReturnValue?: number;
}

/** Message and wait state of one guest thread; its registers belong to the CPU backend */
export class Thread {
  messageQueue: WinMsg[] = [];
  waitingForMessage = false;
  _onMessageAvailable: (() => void) | null = null;
  // Suspend generation — incremented every time a suspended thunk completes.
  // Async resume callbacks capture this; a mismatch means the suspension they
  // belong to is gone (already resumed or superseded) and they must not fire.
  suspendSeq = 0;

  wndProcDepth = 0;
  wndProcResult = 0;
  _wndProcFrames: WndProcFrame[] = [];
  _wndProcSetupPending = false;
  _currentThunkStackBytes = 0;

  constructor(readonly id: number) {}
}
