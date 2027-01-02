import type { Emulator } from '../emulator';
import type { DosCpu, DosDevices } from '../machine/dos-machine';
import type { InterruptControllers } from '../machine/pic';

const IRQ_TIMER = 0, IRQ_KEYBOARD = 1, IRQ_MOUSE = 12;
export const IRQ_GUS = 5, IRQ_SOUND_BLASTER = 7;

const PIT_HZ = 1193182;
const PIT_MAX_RELOAD = 0x10000;
/** Timer ticks missed for longer than this are dropped, e.g. after a background tab */
const MAX_TIMER_LAG_MS = 100;

const PORT_KBD_DATA = 0x60, PORT_KBD_STATUS = 0x64;
const KBD_OUTPUT_FULL = 0x01;
const SCANCODE_EXTENDED = 0xE0;
/** Minimum distance between keys, so programs that poll see each of them */
const KEY_INTERVAL_MS = 30;

/** Milliseconds between timer interrupts as programmed into PIT channel 0 */
function timerInterval(emu: Emulator): number {
  return ((emu._pitCounters[0] || PIT_MAX_RELOAD) / PIT_HZ) * 1000;
}

/** Interrupt sources and ports of the emulated PC */
export class PcDevices implements DosDevices {
  constructor(private readonly emu: Emulator) {}

  portIn(port: number): number { return this.emu.portIn(port); }
  portOut(port: number, value: number): void {
    this.emu.portOut(port, value);
    // Handlers of a timer that is faster than poll() drive their device through ports
    this.pollTimer(performance.now());
  }
  portInWord(port: number): number { return this.emu.portInWord(port); }
  portOutWord(port: number, value: number): void { this.emu.portOutWord(port, value); }

  private get pic(): InterruptControllers { return (this.emu.cpu as unknown as DosCpu).pic; }

  raise(irq: number): void { this.pic.raise(irq); }

  poll(): void {
    const now = performance.now();
    this.pollTimer(now);
    this.pollKeyboard(now);
    this.emu.dosAudio.tickDMA();
    if (this.emu.dosMouse.pendingCallbackMask) this.raise(IRQ_MOUSE);
  }

  /** Milliseconds until the timer or a waiting key interrupts next */
  nextInterruptDelay(): number {
    const delay = Math.max(0, this.emu._dosLastTimerTick + timerInterval(this.emu) - performance.now());
    return this.emu._pendingHwKeys.length ? Math.min(delay, KEY_INTERVAL_MS) : delay;
  }

  private pollTimer(now: number): void {
    const { emu } = this;
    const interval = timerInterval(emu);
    const late = now - emu._dosLastTimerTick;
    if (late < interval || this.pic.isRequested(IRQ_TIMER)) return;
    emu._dosLastTimerTick = late > Math.max(MAX_TIMER_LAG_MS, interval * 2) ? now : emu._dosLastTimerTick + interval;
    this.raise(IRQ_TIMER);
  }

  private pollKeyboard(now: number): void {
    const { emu } = this;
    const next = emu._pendingHwKeys[0];
    if (next === undefined) return;
    const elapsed = now - emu._lastHwKeyDeliverTime;
    // Wait until the previous code was handled, unless nobody listens to the interrupt
    const busy = this.pic.isRequested(IRQ_KEYBOARD) || this.pic.isInService(IRQ_KEYBOARD);
    if (busy && elapsed < KEY_INTERVAL_MS) return;
    if (next !== SCANCODE_EXTENDED && !emu._kbdAfterPrefix && elapsed < KEY_INTERVAL_MS) return;

    emu._pendingHwKeys.shift();
    emu._currentHwKeyChar = emu._pendingHwKeyChars.get(next);
    emu._pendingHwKeyChars.delete(next);
    emu._kbdAfterPrefix = next === SCANCODE_EXTENDED;
    emu._ioPorts.set(PORT_KBD_DATA, next);
    emu._ioPorts.set(PORT_KBD_STATUS, (emu._ioPorts.get(PORT_KBD_STATUS) ?? 0) | KBD_OUTPUT_FULL);
    emu._lastHwKeyDeliverTime = now;
    this.raise(IRQ_KEYBOARD);
  }
}
