import type { Emulator, Win32Dll } from '../emulator';
import type { MmTimers } from './mm-timer';
import * as mm from './winmm-constants';
import { MidiOut } from './winmm-midi-out';
import { notify, writePosition, type Listener } from './winmm-shared';

const MEVT_LONG = 0x80000000, MEVT_CALLBACK = 0x40000000, MEVT_SHORTMSG = 0, MEVT_TEMPO = 1, MEVT_LONGMSG = 0x80;
const OFFSET_EVENT = 8, OFFSET_PARAMETERS = 12;
const MIDIPROP_SET = 0x80000000, MIDIPROP_GET = 0x40000000, MIDIPROP_TIMEDIV = 1, MIDIPROP_TEMPO = 2, SIZEOF_PROPERTY = 8;
const DEFAULT_TEMPO = 500000, DEFAULT_DIVISION = 96;
const SMPTE = 0x8000;
const PUMP_MS = 25, LOOKAHEAD_MS = 120;

interface Buffer { header: number; at: number; end: number; offset: number }

/** Plays buffers of timed events. Times are in milliseconds since the stream was started, without pauses */
class MidiStream extends MidiOut {
  tempo = DEFAULT_TEMPO;
  division = DEFAULT_DIVISION;
  private readonly buffers: Buffer[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  /** performance.now() at time 0, while it runs */
  private origin = 0;
  private stoppedAt = 0;
  /** The last event that was handed on */
  private tick = 0;
  private time = 0;
  /** From here on the present tempo holds */
  private tempos: { tick: number; time: number; msPerTick: number }[] = [{ tick: 0, time: 0, msPerTick: 0 }];

  constructor(private readonly emu: Emulator, listener: Listener, private readonly tell: (message: number, header: number) => void) { super(emu, listener); }

  get running(): boolean { return this.timer !== undefined; }
  get milliseconds(): number { return this.running ? performance.now() - this.origin : this.stoppedAt; }
  get ticks(): number {
    const now = this.milliseconds, from = [...this.tempos].reverse().find(({ time }) => time <= now) ?? this.tempos[0];
    return from.tick + (now - from.time) / (from.msPerTick || this.msPerTick);
  }

  private get msPerTick(): number {
    const { division } = this;
    return division & SMPTE ? 1000 / ((0x100 - (division >> 8 & 0xFF)) * (division & 0xFF)) : this.tempo / 1000 / division;
  }

  setTempo(tempo: number): void {
    this.tempo = tempo || DEFAULT_TEMPO;
    this.tempos = [...this.tempos.slice(-15), { tick: this.tick, time: this.time, msPerTick: this.msPerTick }];
  }

  add(header: number): void {
    const { memory } = this.emu, at = memory.readU32(header);
    // A stream that ran dry goes on from now
    if (!this.buffers.length && this.milliseconds > this.time) {
      this.tick = this.ticks;
      this.time = this.milliseconds;
      this.tempos = [{ tick: this.tick, time: this.time, msPerTick: this.msPerTick }];
    }
    this.buffers.push({ header, at, end: at + memory.readU32(header + mm.HDR_RECORDED), offset: at });
  }

  restart(): void {
    if (this.running) return;
    this.origin = performance.now() - this.stoppedAt;
    this.timer = setInterval(() => this.pump(), PUMP_MS);
    this.pump();
  }

  pause(): void {
    if (!this.running) return;
    this.stoppedAt = this.milliseconds;
    clearInterval(this.timer);
    this.timer = undefined;
    this.synth?.letRing?.();
  }

  stop(): void {
    this.pause();
    this.reset();
    this.stoppedAt = this.tick = this.time = 0;
    this.tempos = [{ tick: 0, time: 0, msPerTick: this.msPerTick }];
    while (this.buffers.length) this.giveBack();
  }

  override close(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    super.close();
  }

  private giveBack(): void {
    const { header } = this.buffers.shift()!, { memory } = this.emu, at = header + mm.HDR_FLAGS;
    memory.writeU32(at, memory.readU32(at) & ~mm.MHDR_INQUEUE | mm.HDR_DONE);
    this.tell(mm.MM_MOM_DONE, header);
  }

  private pump(): void {
    const { memory } = this.emu;
    if (this.emu.halted) { this.close(); return; }
    while (this.running && this.buffers.length) {
      const buffer = this.buffers[0], now = this.milliseconds;
      if (buffer.at + OFFSET_PARAMETERS > buffer.end) {
        if (this.time > now) return; // the last event is still to come
        this.giveBack();
        continue;
      }
      const delta = memory.readU32(buffer.at), time = this.time + delta * this.msPerTick;
      const event = memory.readU32(buffer.at + OFFSET_EVENT), kind = event >>> 24 & ~(MEVT_CALLBACK >>> 24), parameter = event & 0xFFFFFF;
      // Callbacks come when the event is heard
      if (time > now + (event & MEVT_CALLBACK ? 0 : LOOKAHEAD_MS)) return;
      this.tick += delta;
      this.time = time;
      if (kind === MEVT_SHORTMSG) this.sendShort(parameter, time - now);
      else if (kind === MEVT_TEMPO) this.setTempo(parameter);
      else if (kind === MEVT_LONGMSG) this.sendLong(memory.slice(buffer.at + OFFSET_PARAMETERS, parameter), time - now);
      if (event & MEVT_CALLBACK) {
        memory.writeU32(buffer.header + mm.MIDIHDR_OFFSET, buffer.at - buffer.offset);
        this.tell(mm.MM_MOM_POSITIONCB, buffer.header);
      }
      buffer.at += OFFSET_PARAMETERS + (event & MEVT_LONG ? parameter + 3 & ~3 : 0);
    }
  }
}

/** midiStream*: buffers of events that play by themselves */
export function registerMidiStream(emu: Emulator, winmm: Win32Dll, timers: MmTimers): void {
  const { memory } = emu;
  const withStream = (name: string, args: number, handler: (stream: MidiStream, handle: number) => number | void) => winmm.register(name, args, () => {
    const found = emu.handles.get(emu.readArg(0));
    return found instanceof MidiStream ? handler(found, emu.readArg(0)) ?? mm.MMSYSERR_NOERROR : mm.MMSYSERR_INVALHANDLE;
  });

  winmm.register('midiStreamOpen', 6, () => { // (handle, device, 1, callback, instance, flags)
    const [result, device, , callback, instance, flags] = [0, 1, 2, 3, 4, 5].map(i => emu.readArg(i)), id = device ? memory.readU32(device) : 0;
    if (!result || !device) return mm.MMSYSERR_INVALPARAM;
    if (id !== 0 && id !== mm.WAVE_MAPPER) return mm.MMSYSERR_BADDEVICEID;
    const stream = new MidiStream(emu, { callback, instance, flags }, (message, header) => notify(emu, timers, stream.listener, message, handle, header));
    const handle = emu.handles.alloc('midiout', stream);
    memory.writeU32(device, 0);
    memory.writeU32(result, handle);
    notify(emu, timers, stream.listener, mm.MM_MOM_OPEN, handle, 0);
    return mm.MMSYSERR_NOERROR;
  });
  withStream('midiStreamClose', 1, (stream, handle) => {
    stream.stop();
    stream.close();
    emu.handles.free(handle);
    notify(emu, timers, stream.listener, mm.MM_MOM_CLOSE, handle, 0);
  });
  withStream('midiStreamOut', 3, stream => {
    const header = emu.readArg(1), flags = header ? memory.readU32(header + mm.HDR_FLAGS) : 0;
    if (!header) return mm.MMSYSERR_INVALPARAM;
    if (!(flags & mm.HDR_PREPARED)) return mm.MIDIERR_UNPREPARED;
    if (flags & mm.MHDR_INQUEUE) return mm.MIDIERR_STILLPLAYING;
    memory.writeU32(header + mm.HDR_FLAGS, flags & ~mm.HDR_DONE | mm.MHDR_INQUEUE);
    stream.add(header);
  });
  withStream('midiStreamRestart', 1, stream => stream.restart());
  withStream('midiStreamPause', 1, stream => stream.pause());
  withStream('midiStreamStop', 1, stream => stream.stop());
  withStream('midiStreamPosition', 3, stream => {
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    writePosition(emu, emu.readArg(1), [[mm.TIME_TICKS, stream.ticks], [mm.TIME_MS, stream.milliseconds]]);
  });
  withStream('midiStreamProperty', 3, stream => { // (stream, property, what)
    const at = emu.readArg(1), what = emu.readArg(2), which = what & 0xFFFF, isTempo = which === MIDIPROP_TEMPO;
    if (!at || memory.readU32(at) < SIZEOF_PROPERTY) return mm.MMSYSERR_INVALPARAM;
    if (!isTempo && which !== MIDIPROP_TIMEDIV) return mm.MMSYSERR_INVALPARAM;
    if (what & MIDIPROP_GET) memory.writeU32(at + 4, isTempo ? stream.tempo : stream.division);
    else if (!(what & MIDIPROP_SET)) return mm.MMSYSERR_INVALPARAM;
    else if (isTempo) stream.setTempo(memory.readU32(at + 4));
    else if (stream.running) return mm.MMSYSERR_INVALPARAM; // only a stopped stream can be told how long its ticks are
    else stream.division = memory.readU32(at + 4) & 0xFFFF || DEFAULT_DIVISION;
  });
}
