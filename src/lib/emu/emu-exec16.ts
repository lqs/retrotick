import type { Emulator } from './emulator';
import type { WindowInfo } from './win32/user32/types';
import { reportStop } from './emu-exec';
import type { NeCpu } from './machine/ne-machine';
import { THUNK_LINEAR_BASE, THUNK_SELECTOR, TILE_SIZE, WNDPROC_RETURN_THUNK_16 } from './ne-selectors';

const TICK_MS = 50;
/** Longest a window procedure may run before the browser gets a turn */
const WNDPROC_YIELD_MS = 40;
/** Give up on a nested window procedure that never returns */
const NESTED_WNDPROC_LIMIT_MS = 10_000;
/** API calls between checks of the clock and of pending screen updates */
const CALLS_PER_TIME_CHECK = 256;

export function emuCompleteThunk16(emu: Emulator, retVal: number, stackBytes: number): void {
  // Win16 PASCAL: 16-bit returns in AX, 32-bit returns (DWORD/FARPROC) in DX:AX
  emu.cpu.reg[0] = (emu.cpu.reg[0] & 0xFFFF0000) | (retVal & 0xFFFF); // AX = low word
  emu.cpu.reg[2] = (emu.cpu.reg[2] & 0xFFFF0000) | ((retVal >>> 16) & 0xFFFF); // DX = high word
  // Pop FAR return address (IP, then CS)
  const ip = emu.cpu.pop16();
  const cs = emu.cpu.pop16();
  // Pop PASCAL args
  if (stackBytes > 0) {
    const sp = (emu.cpu.reg[4] & 0xFFFF) + stackBytes;
    emu.cpu.reg[4] = (emu.cpu.reg[4] & ~0xFFFF) | (sp & 0xFFFF);
  }
  emu.cpu.cs = cs;
  emu.cpu.eip = (emu.cpu.segBase(cs)) + ip;
}

export function emuCallWndProc16(emu: Emulator, wndProc: number, hwnd: number, message: number, wParam: number, lParam: number, last = false): number | undefined {
  if (!wndProc) return 0;

  emu.wndProcDepth++;

  const savedSP = emu.cpu.reg[4] & 0xFFFF;
  const savedDS = emu.cpu.ds;
  const savedCS = emu.cpu.cs;
  const savedEIP = emu.cpu.eip;
  const savedEBX = emu.cpu.reg[3];
  const savedESI = emu.cpu.reg[6];
  const savedEDI = emu.cpu.reg[7];
  const savedEBP = emu.cpu.reg[5];

  // Set DS to the module that owns this wndProc (MakeProcInstance would set this).
  // DLL wndProcs (e.g. COMMCTRL toolbar) need the DLL's DS, not the app's.
  if (emu.isNE && emu.ne) {
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    const classHInst = wnd?.classInfo?.hInstance;
    if (classHInst && emu.neDllDataSegs.has(classHInst)) {
      emu.cpu.ds = classHInst;
    } else {
      emu.cpu.ds = emu.ne.dataSegSelector;
    }
  }

  // Push PASCAL args (left to right): hwnd, message, wParam, lParam
  emu.cpu.push16(hwnd & 0xFFFF);
  emu.cpu.push16(message & 0xFFFF);
  emu.cpu.push16(wParam & 0xFFFF);
  emu.cpu.push32(lParam); // LONG = 4 bytes

  // Push FAR return address (WNDPROC_RETURN thunk)
  emu.cpu.push16(THUNK_SELECTOR);
  emu.cpu.push16(WNDPROC_RETURN_THUNK_16 - THUNK_LINEAR_BASE);

  // Set CS:IP to wndProc (linear address → SEG:OFFSET lookup)
  const cpu = emu.cpu as unknown as NeCpu;
  const codeSelector = wndProc > 0xFFFF ? cpu.findCodeSelector(wndProc) : cpu.cs;
  if (codeSelector !== undefined) {
    cpu.cs = codeSelector;
    cpu.eip = wndProc > 0xFFFF ? wndProc : cpu.segBase(codeSelector) + wndProc;
  } else {
    // No segment contains this address — can't execute, bail out
    console.warn(`[MSG16] callWndProc16: no segment for wndProc=0x${wndProc.toString(16)} msg=0x${message.toString(16)} hwnd=0x${hwnd.toString(16)}`);
    emu.cpu.reg[4] = (emu.cpu.reg[4] & 0xFFFF0000) | (savedSP & 0xFFFF);
    emu.cpu.cs = savedCS;
    emu.cpu.eip = savedEIP;
    emu.cpu.ds = savedDS;
    emu.cpu.reg[3] = savedEBX;
    emu.cpu.reg[5] = savedEBP;
    emu.cpu.reg[6] = savedESI;
    emu.cpu.reg[7] = savedEDI;
    emu.wndProcDepth--;
    return 0;
  }

  const frame = {
    savedEBX, savedEBP, savedESI, savedEDI,
    savedDS, savedSP,
    outerStackBytes: 0,
    outerCompleter: emuCompleteThunk16,
  };

  const targetDepth = emu.wndProcDepth - 1;
  // Only the outermost call may yield to the browser, and only as the last step of an
  // API handler: others go on at once, and would run the program on top of this call.
  const canYield = last && targetDepth === 0;
  const startTime = performance.now();
  let timedOut = false;

  while (emu.wndProcDepth > targetDepth && !emu.halted && !emu.cpu.halted) {
    const elapsed = performance.now() - startTime;
    if (canYield && elapsed > WNDPROC_YIELD_MS) {
      // Push frame so the tick loop continues executing this wndproc
      emu._wndProcFrames.push(frame);
      emu._wndProcSetupPending = true;
      return undefined;
    }
    if (elapsed > NESTED_WNDPROC_LIMIT_MS) { timedOut = true; break; }

    const eip = emu.cpu.eip >>> 0;
    const thunk = emu.thunkPages.has(eip >>> 12) ? emu.thunkToApi.get(eip) : undefined;
    if (thunk) {
      const key = `${thunk.dll}:${thunk.name}`;
      emu.diagThunk(`[d=${emu.wndProcDepth}] ${key}`);
      const handler = emu.apiDefs.get(key)?.handler;
      if (handler) {
        if (key === 'SYSTEM:WNDPROC_RETURN') {
          handler(emu);
          break;
        }
        emu._currentThunkStackBytes = thunk.stackBytes;
        const retVal = handler(emu);
        // If a nested callWndProc16 was set up, execute it within this loop
        if (emu._wndProcSetupPending) {
          emu._wndProcSetupPending = false;
          const nestedFrame = emu._wndProcFrames[emu._wndProcFrames.length - 1];
          nestedFrame.outerStackBytes = thunk.stackBytes;
          nestedFrame.outerCompleter = emuCompleteThunk16;
          if (emu.waitingForMessage) {
            emu._wndProcFrames.push(frame);
            emu._wndProcSetupPending = true;
            break;
          }
          continue;
        }
        if (retVal === undefined) {
          if (emu.waitingForMessage) {
            emu._wndProcFrames.push(frame);
            emu._wndProcSetupPending = true;
            break;
          }
          // Handler adjusted EIP/ESP directly — continue execution
          continue;
        }
        if (emu.waitingForMessage || emu.halted) break;
        emuCompleteThunk16(emu, retVal as number, thunk.stackBytes);
      } else {
        console.warn(`Unimplemented Win16 API: ${key}`);
        emuCompleteThunk16(emu, 0, thunk.stackBytes);
      }
    } else {
      (emu.cpu as NeCpu).step();
    }
  }

  // If waiting, push frame for emuTick to complete
  if ((emu.waitingForMessage || emu._wndProcSetupPending) && !emu._wndProcFrames.includes(frame)) {
    emu._wndProcFrames.push(frame);
    emu._wndProcSetupPending = true;
    return undefined;
  }
  if (emu._wndProcSetupPending) {
    return undefined;
  }

  if (timedOut) {
    console.warn(`[MSG16] WndProc timed out for msg 0x${message.toString(16)} EIP=0x${(emu.cpu.eip >>> 0).toString(16)} CS=${emu.cpu.cs} hwnd=0x${hwnd.toString(16)} wndProc=0x${wndProc.toString(16)} depth=${emu.wndProcDepth}\n  THUNK TRACE:\n${emu.diagThunkDump()}`);
    emu.wndProcDepth = targetDepth;
  }

  // Synchronous return — always restore SP, DS, CS:EIP, and callee-saved registers.
  // SP restoration is critical: even if the WndProc completed normally
  // (RETF cleaned up args), we force SP back to guarantee no leak.
  // CS:EIP restoration prevents the tick loop from seeing a stale WNDPROC_RETURN
  // address and misinterpreting it as a new thunk invocation.
  emu.cpu.reg[4] = (emu.cpu.reg[4] & 0xFFFF0000) | (savedSP & 0xFFFF);
  emu.cpu.cs = savedCS;
  emu.cpu.eip = savedEIP;
  emu.cpu.ds = savedDS;
  emu.cpu.reg[3] = savedEBX;
  emu.cpu.reg[5] = savedEBP;
  emu.cpu.reg[6] = savedESI;
  emu.cpu.reg[7] = savedEDI;

  return emu.wndProcResult;
}

/** One scheduler turn of a Win16 program; queues the next one unless it waits or ended. */
export function emuTick16(emu: Emulator): void {
  emu._tickRunning = true;
  // Fresh per-tick budget for synthesized WM_PAINT (animation busy-loops)
  emu._paintSynthBudget = 8;
  try {
    runSlice(emu);
  } catch (err) {
    console.error(`[EMU] tick() error at EIP=0x${(emu.cpu.eip >>> 0).toString(16)}:`, err);
    emu.haltReason = 'internal emulator error';
    emu.halted = true;
  }
  emu._tickRunning = false;

  if (emu.halted) reportStop(emu);
  else if (emu.running && !emu.waitingForMessage) {
    emu._tickCount++;
    requestAnimationFrame(emu.tick);
  }
}

/** PeekMessage lets other programs run: one that only polls gives up the rest of its time */
const IDLE_POLLS_PER_SLICE = 100;

/** Run until the program waits, exits or has used up its time slice */
function runSlice(emu: Emulator): void {
  const start = performance.now();
  let calls = 0;
  emu.idlePolls = 0;
  while (!emu.halted && !emu.waitingForMessage) {
    const eip = emu.cpu.eip >>> 0;
    const thunk = emu.thunkPages.has(eip >>> 12) ? emu.thunkToApi.get(eip) : undefined;
    if (thunk) {
      emu._lastThunkTick = emu._tickCount;
      if (!dispatchThunk(emu, thunk)) break;
      if (emu.idlePolls >= IDLE_POLLS_PER_SLICE) break;
      if (++calls % CALLS_PER_TIME_CHECK) continue;
    } else {
      if (eip >= THUNK_LINEAR_BASE && eip < THUNK_LINEAR_BASE + TILE_SIZE) {
        crash(emu, `jump to unknown API address 0x${eip.toString(16)}`);
        break;
      }
      (emu.cpu as NeCpu).step();
      if (emu.cpu.halted) { crash(emu, emu.cpu.haltReason); break; }
      if (emu.thunkToApi.has(emu.cpu.eip >>> 0)) continue;
    }
    if (performance.now() - start > TICK_MS) break;
    // Let the browser show intermediate frames
    if (emu.screenDirty) { emu.screenDirty = false; break; }
  }
}

function crash(emu: Emulator, reason: string): void {
  const { cpu, memory } = emu;
  const hex = (n: number) => (n & 0xFFFF).toString(16);
  const callers: string[] = [];
  const stackBase = cpu.segBase(cpu.ss);
  for (let bp = cpu.reg[5] & 0xFFFE, i = 0; bp && i < 12; i++) {
    callers.push(`${hex(memory.readU16(stackBase + bp + 4))}:${hex(memory.readU16(stackBase + bp + 2))}`);
    const next = memory.readU16(stackBase + bp) & 0xFFFE;
    if (next <= bp) break;
    bp = next;
  }
  const code = [...memory.slice(cpu.eip >>> 0, 8)].map(b => b.toString(16).padStart(2, '0')).join(' ');
  console.error(`[NE] ${reason}\n  CS:IP=${hex(cpu.cs)}:${hex(cpu.eip - cpu.segBase(cpu.cs))} [${code}]`
    + ` SS:SP=${hex(cpu.ss)}:${hex(cpu.reg[4])} DS=${hex(cpu.ds)} ES=${hex(cpu.es)}`
    + ` AX=${hex(cpu.reg[0])} BX=${hex(cpu.reg[3])} CX=${hex(cpu.reg[1])} DX=${hex(cpu.reg[2])}`
    + ` SI=${hex(cpu.reg[6])} DI=${hex(cpu.reg[7])} BP=${hex(cpu.reg[5])}`
    + `\n  callers: ${callers.join(' ')}\n  THUNK TRACE:\n${emu.diagThunkDump()}`);
  emu.haltReason = reason;
  emu.halted = true;
}

/** Run one API call; returns false when the program cannot continue right away. */
function dispatchThunk(emu: Emulator, thunk: { dll: string; name: string; stackBytes: number; displayName?: string }): boolean {
  const key = `${thunk.dll}:${thunk.name}`;
  emu.diagThunk(key);
  const handler = emu.apiDefs.get(key)?.handler;
  if (!handler) {
    emu.haltReason = `Unimplemented API: ${thunk.dll}:${thunk.displayName || thunk.name}`;
    emu.halted = true;
    return false;
  }
  if (key === 'SYSTEM:WNDPROC_RETURN') {
    const frame = emu._wndProcFrames.shift();
    if (!frame && emu.wndProcDepth <= 0) {
      crash(emu, 'return from a window procedure that was not called');
      return false;
    }
    handler(emu);
    if (frame) {
      emu.cpu.reg[3] = frame.savedEBX;
      emu.cpu.reg[5] = frame.savedEBP;
      emu.cpu.reg[6] = frame.savedESI;
      emu.cpu.reg[7] = frame.savedEDI;
      if (frame.savedDS !== undefined) emu.cpu.ds = frame.savedDS;
      // Complete the API call (e.g. DispatchMessage) that ran this window procedure
      frame.outerCompleter(emu, frame.outerReturnValue ?? emu.wndProcResult, frame.outerStackBytes);
    }
    return true;
  }
  if (emu.traceApi) console.log(`[API] ${key}`);
  emu._currentThunkStackBytes = thunk.stackBytes;
  const retVal = handler(emu);
  if (emu._wndProcSetupPending) {
    // The handler started a window procedure that is still running
    emu._wndProcSetupPending = false;
    const frame = emu._wndProcFrames[emu._wndProcFrames.length - 1];
    frame.outerStackBytes = thunk.stackBytes;
    frame.outerCompleter = emuCompleteThunk16;
    if (retVal !== undefined) frame.outerReturnValue = retVal as number;
    return true;
  }
  // undefined: the handler set CS:IP itself or suspended the program
  if (retVal === undefined) return !emu.waitingForMessage;
  if (emu.halted || emu.waitingForMessage) return false;
  emuCompleteThunk16(emu, retVal as number, thunk.stackBytes);
  return true;
}
