import type { Emulator } from '../emulator';
import type { KernelRuntime } from '../v86/kernel-runtime';

const TIME_PERIODIC = 0x0001;
const TIME_CALLBACK_EVENT_SET = 0x0010, TIME_CALLBACK_EVENT_PULSE = 0x0020;
const STACK_SIZE = 0x10000;
/** Missed periods beyond this are dropped, e.g. after a background tab */
const MAX_LAG_MS = 200;

interface MmTimer { id: number; callback: number; user: number; delay: number; flags: number; due: number }

/**
 * Multimedia timers. As in Windows, their callbacks come on a thread of their own that
 * interrupts whatever the program is doing, one after the other in order of due time.
 */
export class MmTimers {
  private readonly timers = new Map<number, MmTimer>();
  private nextId = 1;
  private readonly calls: { callback: number; args: number[] }[] = [];
  private threadRunning = false;
  private wake: (() => void) | null = null;
  private timeout: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly emu: Emulator) {}

  set(delay: number, callback: number, user: number, flags: number): number {
    const id = this.nextId++;
    const period = Math.max(delay, 1);
    this.timers.set(id, { id, callback, user, delay: period, flags, due: performance.now() + period });
    if (!this.threadRunning) this.startThread(); else this.schedule();
    return id;
  }

  /** Call the program back from the same thread, as drivers do */
  call(callback: number, args: number[]): void {
    this.calls.push({ callback, args });
    if (!this.threadRunning) this.startThread(); else this.schedule();
  }

  kill(id: number): boolean { return this.timers.delete(id); }

  private startThread(): void {
    const kernel = this.emu._v86Runtime as KernelRuntime | null;
    if (!kernel?.current || !this.emu._kernelMakeComThunk) return;
    this.threadRunning = true;
    // The thread's entry point is an API whose handler never returns
    const entry = this.emu._kernelMakeComThunk('timer thread', 4, () => this.next());
    kernel.createThread(kernel.current, entry, 0, STACK_SIZE).urgent = true;
  }

  private earliest(): MmTimer | null {
    let first: MmTimer | null = null;
    for (const timer of this.timers.values()) if (!first || timer.due < first.due) first = timer;
    return first;
  }

  /** On the timer thread: call back everything that is due, then wait */
  private next(): number | undefined {
    const { emu } = this;
    const now = performance.now();
    for (let call = this.calls.shift(); call; call = this.calls.shift()) {
      if ((emu._v86Runtime as KernelRuntime).redirectToCallback(call.callback, call.args, emu, () => this.next())) return undefined;
    }
    for (let timer = this.earliest(); timer && timer.due <= now; timer = this.earliest()) {
      if (timer.flags & TIME_PERIODIC) {
        timer.due = now - timer.due > MAX_LAG_MS ? now + timer.delay : timer.due + timer.delay;
      } else {
        this.timers.delete(timer.id);
      }
      if (timer.flags & (TIME_CALLBACK_EVENT_SET | TIME_CALLBACK_EVENT_PULSE)) {
        emu._signalEvent?.(timer.callback);
        continue;
      }
      const kernel = emu._v86Runtime as KernelRuntime;
      if (kernel.redirectToCallback(timer.callback, [timer.id, 0, timer.user, 0, 0], emu, () => this.next())) return undefined;
    }
    this.wake = emu.parkThen(() => this.next(), 0);
    this.schedule();
    return undefined;
  }

  /** Have the waiting thread go on when the next timer is due */
  private schedule(): void {
    if (!this.wake) return;
    if (this.timeout !== null) clearTimeout(this.timeout);
    this.timeout = null;
    const timer = this.earliest();
    if (!timer && !this.calls.length) return;
    this.timeout = setTimeout(() => {
      const wake = this.wake;
      this.wake = this.timeout = null;
      wake?.();
    }, timer && !this.calls.length ? Math.max(0, timer.due - performance.now()) : 0);
  }
}
