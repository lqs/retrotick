import type { Song } from './smf';
import type { MidiOutput } from './synth';

const PUMP_MS = 25;
/** How far ahead messages are handed to the output, which times them exactly */
const LOOKAHEAD_MS = 120;
const NOTE_OFF = 0x80, NOTE_ON = 0x90, KEY_PRESSURE = 0xA0, CHANNEL_PRESSURE = 0xD0, PITCH_BEND = 0xE0;
const GS_RESET = [0xF0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7F, 0x00, 0x41, 0xF7];

/** Plays a song; its clock also runs when there is no output */
export class MidiPlayer {
  playing = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private startedAt = 0;   // performance.now() at time 0 of the song, while it plays
  private stoppedAt = 0;   // time of the song while it stands still
  private endMs = 0;
  private next = 0;
  private onEnd: () => void = () => {};

  /** Without an output only the clock runs. `alive` tells whether the program that plays the song still runs */
  constructor(readonly song: Song, private readonly output: MidiOutput | null, private readonly alive: () => boolean) {}

  get positionMs(): number {
    return this.playing ? Math.min(performance.now() - this.startedAt, this.endMs) : this.stoppedAt;
  }

  play(endMs: number, onEnd: () => void): void {
    this.stop();
    const { song: { events }, stoppedAt } = this;
    this.startedAt = performance.now() - stoppedAt;
    this.endMs = Math.min(endMs, this.song.durationMs);
    this.onEnd = onEnd;
    this.next = events.findIndex(e => e.ms >= stoppedAt);
    if (this.next < 0) this.next = events.length;
    this.restoreState();
    this.playing = true;
    this.timer = setInterval(() => this.pump(), PUMP_MS);
    this.pump();
  }

  stop(): void {
    if (!this.playing) return;
    this.stoppedAt = this.positionMs;
    this.playing = false;
    clearInterval(this.timer);
    this.output?.silence();
  }

  seek(ms: number): void {
    this.stop();
    this.stoppedAt = Math.max(0, Math.min(ms, this.song.durationMs));
  }

  /** Send the instruments, controllers and pitch bends that hold where the song goes on */
  private restoreState(): void {
    const { output } = this;
    if (!output) return;
    output.send(GS_RESET, 0);
    const bends = new Map<number, number[]>();
    for (const { data } of this.song.events.slice(0, this.next)) {
      const kind = data[0] < 0xF0 ? data[0] & 0xF0 : data[0];
      if (kind === PITCH_BEND) bends.set(data[0], data);
      else if (![NOTE_OFF, NOTE_ON, KEY_PRESSURE, CHANNEL_PRESSURE].includes(kind)) output.send(data, 0);
    }
    for (const data of bends.values()) output.send(data, 0);
  }

  private pump(): void {
    if (!this.alive()) { this.stop(); return; }
    const { song: { events }, output } = this, now = performance.now() - this.startedAt;
    const until = Math.min(now + LOOKAHEAD_MS, this.endMs);
    for (; this.next < events.length && events[this.next].ms <= until; this.next++) {
      output?.send(events[this.next].data, events[this.next].ms - now);
    }
    if (now < this.endMs) return;
    this.stop();
    this.onEnd();
  }
}
