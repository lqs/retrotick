import type { Emulator } from '../../emulator';
import { SoundOutput } from './output';

const DEFAULT_RATE = 44100;
const LEAD_SECONDS = 0.15;   // how long sound goes on while the page is busy
const WRITE_SECONDS = 0.015; // what lies this close to the play cursor is not read again in time
const INTERVAL_MS = 20;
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
  position: number;        // sample frame, with fraction, that is heard at clock frame `since`, or where a silent voice will start
  since: number;
}

const gain = (hundredths: number): number => (hundredths <= -10000 ? 0 : 10 ** (Math.min(hundredths, 0) / HUNDREDTHS_DB));
const blockSize = (f: SampleFormat): number => f.channels * (f.bits >> 3);
export const frameCount = (voice: Voice): number => Math.floor(voice.size / blockSize(voice.format));

/**
 * Mixes voices while they play. Programs write into a buffer shortly before it is heard, so the sound of the next
 * moments is mixed again and again until then. Without a running AudioContext time goes on in silence.
 */
export class Mixer {
  private readonly voices = new Set<Voice>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private output: SoundOutput | null = null;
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

  /** The first clock frame that sound can still be chosen for */
  private next(): number { return Math.ceil(this.now() + WRITE_SECONDS * this.rate); }

  play(voice: Voice, looping: boolean): void {
    const playing = this.isPlaying(voice);
    if (playing && voice.looping === looping) return;
    if (playing) this.rebase(voice);
    voice.looping = looping;
    if (!playing) {
      if (this.emu.audioContext?.state === 'suspended') void this.emu.audioContext.resume();
      if (this.voices.has(voice)) voice.position = 0; // it has come to its end
      voice.since = this.next();
      this.voices.add(voice);
      this.timer ??= setInterval(() => this.run(), INTERVAL_MS);
    }
    this.run();
  }

  stop(voice: Voice): void {
    if (!this.voices.has(voice)) return;
    voice.position = this.isPlaying(voice) ? this.cursors(voice).play : 0;
    this.voices.delete(voice);
    this.run();
  }

  /** SetCurrentPosition */
  seek(voice: Voice, frame: number): void {
    const playing = this.isPlaying(voice);
    if (!playing) this.voices.delete(voice);
    voice.position = frame;
    if (!playing) return;
    voice.since = this.next();
    this.run();
  }

  /** SetFrequency, which goes on from where the voice is */
  tune(voice: Voice, frequency: number): void {
    if (this.isPlaying(voice)) this.rebase(voice);
    voice.frequency = frequency;
  }

  /** The program has changed the samples: the page may be too busy to look at them later */
  written(voice: Voice): void { if (this.isPlaying(voice)) this.run(); }

  isPlaying(voice: Voice): boolean {
    return this.voices.has(voice) && (voice.looping || this.now() < voice.since + (frameCount(voice) - voice.position) * (this.rate / voice.frequency));
  }

  /** Sample frame that is heard now, and the first one that can still be changed */
  cursors(voice: Voice): { play: number; write: number } {
    if (!this.isPlaying(voice)) {
      const position = this.voices.has(voice) ? 0 : voice.position;
      return { play: position, write: position };
    }
    const now = this.now(), at = (frame: number) => Math.floor(this.positionAt(voice, Math.max(frame, voice.since))) % Math.max(1, frameCount(voice));
    return { play: at(now), write: at(now + WRITE_SECONDS * this.rate) };
  }

  /** Sample frame of a voice at a clock frame */
  private positionAt(voice: Voice, frame: number): number {
    const position = voice.position + (frame - voice.since) * (voice.frequency / this.rate);
    return voice.looping ? position % Math.max(1, frameCount(voice)) : position;
  }

  private rebase(voice: Voice): void {
    const from = Math.max(this.next(), voice.since);
    voice.position = this.positionAt(voice, from);
    voice.since = from;
  }

  private run(): void {
    const { emu } = this;
    for (const voice of this.voices) {
      if (emu.halted) this.voices.delete(voice);
      else if (!this.isPlaying(voice)) { this.voices.delete(voice); voice.position = 0; }
    }
    if (!this.voices.size) {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.output?.close();
      return;
    }
    const start = Math.ceil(this.now());
    if (!this.audible) return;
    const ctx = emu.audioContext!;
    if (this.output?.ctx !== ctx) this.output = new SoundOutput(ctx);
    const count = Math.ceil(LEAD_SECONDS * this.rate);
    const left = new Float32Array(count), right = new Float32Array(count);
    for (const voice of this.voices) this.mix(voice, start, left, right);
    this.output.write(start - this.base, left, right);
  }

  /** Adds what a voice plays from clock frame `start` on */
  private mix(voice: Voice, start: number, left: Float32Array, right: Float32Array): void {
    const { channels, bits } = voice.format;
    const total = frameCount(voice), step = voice.frequency / this.rate;
    const silent = Math.max(0, voice.since - start);
    if (!total || silent >= left.length) return;
    const from = this.positionAt(voice, start + silent), first = Math.floor(from);
    if (first >= total) return;
    const needed = Math.min(Math.ceil((left.length - silent) * step) + 2, total);
    const data = this.read(voice, first, needed, blockSize(voice.format));
    const samples = bits === 16 ? new Int16Array(data.buffer, 0, data.length >> 1) : data;
    const middle = bits === 16 ? 0 : 128, scale = bits === 16 ? 1 / 32768 : 1 / 128;
    const volume = gain(voice.volume) * scale, leftGain = volume * gain(-voice.pan), rightGain = volume * gain(voice.pan);
    const other = channels > 1 ? 1 : 0, last = total - first - 1;
    for (let i = silent; i < left.length; i++) {
      const offset = from - first + (i - silent) * step, frame = Math.floor(offset), part = offset - frame;
      if (!voice.looping && frame > last) return;
      const at = (frame % needed) * channels, next = (!voice.looping && frame === last ? frame : (frame + 1) % needed) * channels;
      left[i] += leftGain * ((samples[at] - middle) * (1 - part) + (samples[next] - middle) * part);
      right[i] += rightGain * ((samples[at + other] - middle) * (1 - part) + (samples[next + other] - middle) * part);
    }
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
