import type { Emulator } from './emulator';
import { syncVideoMemory } from './dos/index';
import { syncGraphics } from './dos/vga';
import { reportStop, scheduleImmediate } from './emu-exec';
import type { DosCpu } from './machine/dos-machine';

const TICK_MS = 16; // one display frame
/** Sync period for programs that never poll the vertical retrace: 70 Hz */
const FRAME_MS = 14;
/** Browsers clamp nested timeouts to 4 ms */
const MIN_TIMEOUT_MS = 4;

function syncScreen(emu: Emulator): void {
  if (!emu.isGraphicsMode) { syncVideoMemory(emu); return; }
  const now = performance.now();
  if (!emu.vga.pendingSync && now - emu.vga.lastSyncTime <= FRAME_MS) return;
  emu.vga.pendingSync = false;
  emu.vga.lastSyncTime = now;
  syncGraphics(emu);
}

function scheduleNext(emu: Emulator): void {
  if (emu._dosHalted) {
    const delay = emu.dosDevices!.nextInterruptDelay();
    if (delay > MIN_TIMEOUT_MS) setTimeout(emu.tick, delay); else scheduleImmediate(emu.tick);
  } else if (emu.dosSpeedFactor < 1) {
    requestAnimationFrame(emu.tick); // the shortened slice leaves the rest of the frame idle
  } else {
    scheduleImmediate(emu.tick);
  }
}

/** Run a DOS program for one frame, or until it waits for something */
export function emuTickDos(emu: Emulator): void {
  const cpu = emu.cpu as unknown as DosCpu;
  emu._tickRunning = true;
  try {
    const end = performance.now() + TICK_MS * emu.dosSpeedFactor;
    do {
      emu._dosHalted = false;
      cpu.step();
      if (cpu.halted) {
        emu.haltReason = cpu.haltReason || 'illegal instruction';
        emu.halted = true;
      }
      emu._dosHalted = cpu.host.idle;
    } while (!emu.halted && !emu.waitingForMessage && !emu._dosHalted && performance.now() < end);
  } catch (err) {
    console.error(`[DOS] tick() error at 0x${cpu.eip.toString(16)}:`, err);
    emu.haltReason = 'internal emulator error';
    emu.halted = true;
  }
  emu._tickRunning = false;

  syncScreen(emu);
  emu.dosAudio.flushAudio();

  if (emu.halted) reportStop(emu);
  else if (emu.running && !emu.waitingForMessage) {
    emu._tickCount++;
    scheduleNext(emu);
  }
}
