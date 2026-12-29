import type { Emulator } from '../../emulator';

const DEFAULT_RATE = 44100;
const LEAD_SECONDS = 0.05;   // how far sound is mixed ahead of what is heard
const INTERVAL_MS = 10;
const HUNDREDTHS_DB = 2000;  // 20 dB per factor of ten, in hundredths

export interface SampleFormat { channels: number; sampleRate: number; bits: number }

/** A piece of guest memory with samples that can be played */
export interface Voice {
  address: number;
  size: number;            // bytes
  format: SampleFormat;
  frequency: number;       // played samples per second
  volume: number;          // hundredths of a decibel, 0 and less
  pan: number;             // hundredths of a decibel, less than 0 is to the left
  looping: boolean;
  position: number;        // next sample frame to mix, with fraction
  endsAt: number;          // clock frame at which a sound that was not looping is over
}

const gain = (hundredths: number): number => (hundredths <= -10000 ? 0 : 10 ** (Math.min(hundredths, 0) / HUNDREDTHS_DB));
const blockSize = (f: SampleFormat): number => f.channels * (f.bits >> 3);
export const frameCount = (voice: Voice): number => Math.floor(voice.size / blockSize(voice.format));

/** Mixes voices while they play. Without a running AudioContext time goes on in silence */
export class Mixer {
  private readonly voices = new Set<Voice>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private mixed = 0;         // clock frame up to which all voices are mixed
  private lastNow = 0;
  private base = 0;          // clock frame at time 0 of the current time source
  private audible: boolean | null = null;

  constructor(private readonly emu: Emulator) {}

  private get rate(): number { return this.emu.audioContext?.sampleRate ?? DEFAULT_RATE; }

  /** Frames since the start; goes on without a jump when the AudioContext starts or stops */
  private now(): number {
    const ctx = this.emu.audioContext;
    const audible = ctx?.state === 'running';
    const time = (audible ? ctx!.currentTime : performance.now() / 1000) * this.rate;
    if (audible !== this.audible) { this.audible = audible; this.base = Math.round(this.lastNow - time); }
    return this.lastNow = time + this.base;
  }

  play(voice: Voice, looping: boolean): void {
    voice.looping = looping;
    if (this.voices.has(voice)) return;
    if (this.emu.audioContext?.state === 'suspended') void this.emu.audioContext.resume();
    voice.endsAt = Infinity;
    this.mixed = Math.max(this.mixed, Math.ceil(this.now()));
    this.voices.add(voice);
    this.timer ??= setInterval(() => this.run(), INTERVAL_MS);
    this.run();
  }

  stop(voice: Voice): void {
    if (!this.voices.has(voice)) return;
    voice.position = this.cursors(voice).play;
    this.voices.delete(voice);
  }

  isPlaying(voice: Voice): boolean { return this.voices.has(voice) && this.now() < voice.endsAt; }

  /** Sample frame that is heard now, and the first one that can still be changed */
  cursors(voice: Voice): { play: number; write: number } {
    if (!this.isPlaying(voice)) return { play: voice.position, write: voice.position };
    const total = frameCount(voice);
    const ahead = Math.max(0, this.mixed - this.now()) * (voice.frequency / this.rate);
    const play = voice.position - ahead;
    return { play: Math.floor(voice.looping ? ((play % total) + total) % total : Math.max(0, play)), write: Math.floor(voice.position) % total };
  }

  private run(): void {
    const { emu } = this;
    if (!this.voices.size || emu.halted) {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.voices.clear();
      return;
    }
    const now = this.now();
    this.mixed = Math.max(this.mixed, Math.ceil(now));
    const count = Math.ceil(now + LEAD_SECONDS * this.rate) - this.mixed;
    if (count <= 0) return;
    const left = new Float32Array(count), right = new Float32Array(count);
    for (const voice of this.voices) {
      if (voice.endsAt === Infinity) this.mix(voice, left, right);
      else if (now >= voice.endsAt) { this.voices.delete(voice); voice.position = 0; }
    }
    if (this.audible) this.schedule(left, right);
    this.mixed += count;
  }

  private schedule(left: Float32Array<ArrayBuffer>, right: Float32Array<ArrayBuffer>): void {
    const ctx = this.emu.audioContext!;
    const buffer = ctx.createBuffer(2, left.length, this.rate);
    buffer.copyToChannel(left, 0);
    buffer.copyToChannel(right, 1);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start((this.mixed - this.base) / this.rate);
  }

  private mix(voice: Voice, left: Float32Array, right: Float32Array): void {
    const { channels, bits } = voice.format;
    const total = frameCount(voice), step = voice.frequency / this.rate;
    if (!total) { voice.endsAt = this.mixed; return; }
    const block = blockSize(voice.format);
    const first = Math.floor(voice.position);
    const needed = Math.min(Math.ceil(left.length * step) + 2, total);
    const samples = this.read(voice, first, needed, block);
    const wide = bits === 16 ? new Int16Array(samples.buffer, samples.byteOffset, samples.length >> 1) : null;
    const sample = (frame: number, channel: number): number => {
      const at = (frame % needed) * channels + channel;
      return wide ? wide[at] / 32768 : (samples[at] - 128) / 128;
    };
    const leftGain = gain(voice.volume) * gain(-voice.pan), rightGain = gain(voice.volume) * gain(voice.pan);
    const other = channels > 1 ? 1 : 0;
    for (let i = 0; i < left.length; i++) {
      if (!voice.looping && voice.position >= total) { voice.endsAt = this.mixed + i; return; }
      const offset = voice.position - first, frame = Math.floor(offset), part = offset - frame;
      const next = !voice.looping && first + frame + 1 >= total ? frame : frame + 1;
      left[i] += leftGain * (sample(frame, 0) * (1 - part) + sample(next, 0) * part);
      right[i] += rightGain * (sample(frame, other) * (1 - part) + sample(next, other) * part);
      voice.position += step;
    }
    if (voice.looping) voice.position %= total;
  }

  /** `count` frames from `first` on, going round at the end of the buffer */
  private read(voice: Voice, first: number, count: number, block: number): Uint8Array {
    const { memory } = this.emu;
    const start = first * block, length = count * block, end = frameCount(voice) * block;
    const samples = new Uint8Array(length);
    const direct = Math.min(length, end - start);
    samples.set(memory.slice(voice.address + start, direct));
    if (direct < length) samples.set(memory.slice(voice.address, length - direct), direct);
    return samples;
  }
}
