import type { AudioTrack } from './avi';

const WAVE_FORMAT_PCM = 1, WAVE_FORMAT_ADPCM = 2;
const ADPCM_BLOCK_HEADER = 7; // bytes per channel
const MIN_DELTA = 16;
const ADAPTATION = [230, 230, 230, 230, 307, 409, 512, 614, 768, 614, 512, 409, 307, 230, 230, 230];
const COEFFICIENTS = [[256, 0], [512, -256], [0, 0], [192, 64], [240, 0], [460, -208], [392, -232]];

/** One array of samples between -1 and 1 for each channel */
export type Samples = Float32Array<ArrayBuffer>[];

export const canDecodeAudio = (track: AudioTrack): boolean =>
  (track.tag === WAVE_FORMAT_PCM && (track.bits === 8 || track.bits === 16)) || (track.tag === WAVE_FORMAT_ADPCM && track.channels <= 2);

function decodePcm(track: AudioTrack, data: Uint8Array): Samples {
  const { channels, bits } = track, size = bits >> 3;
  const count = Math.floor(data.length / (size * channels));
  return Array.from({ length: channels }, (_, channel) => {
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const at = (i * channels + channel) * size;
      out[i] = size === 1 ? (data[at] - 128) / 128 : ((data[at] | (data[at + 1] << 8)) << 16 >> 16) / 32768;
    }
    return out;
  });
}

function decodeAdpcm(track: AudioTrack, data: Uint8Array): Samples {
  const { channels, blockAlign } = track, header = ADPCM_BLOCK_HEADER * channels;
  const perBlock = (length: number): number => (length < header ? 0 : 2 + Math.floor(((length - header) * 2) / channels));
  const whole = Math.floor(data.length / blockAlign);
  const total = whole * perBlock(blockAlign) + perBlock(data.length % blockAlign);
  const out = Array.from({ length: channels }, () => new Float32Array(total));
  const s16 = (at: number): number => (data[at] | (data[at + 1] << 8)) << 16 >> 16;

  for (let block = 0, start = 0; start + header <= data.length; block++, start += blockAlign) {
    const end = Math.min(start + blockAlign, data.length);
    let written = block * perBlock(blockAlign);
    const states = out.map((samples, c) => {
      const [first, second] = COEFFICIENTS[data[start + c]] ?? COEFFICIENTS[0];
      const word = (index: number): number => s16(start + channels + (index * channels + c) * 2);
      const state = { first, second, delta: word(0), newer: word(1), older: word(2) };
      samples[written] = state.older / 32768;
      samples[written + 1] = state.newer / 32768;
      return state;
    });
    written += 2;
    for (let nibble = 0; nibble < (end - start - header) * 2; nibble++) {
      const c = nibble % channels, state = states[c], byte = data[start + header + (nibble >> 1)];
      const code = nibble & 1 ? byte & 15 : byte >> 4;
      const guess = Math.trunc((state.newer * state.first + state.older * state.second) / 256);
      const sample = Math.max(-32768, Math.min(32767, guess + (code >= 8 ? code - 16 : code) * state.delta));
      state.older = state.newer;
      state.newer = sample;
      state.delta = Math.max(MIN_DELTA, (ADAPTATION[code] * state.delta) >> 8);
      out[c][written + Math.floor(nibble / channels)] = sample / 32768;
    }
  }
  return out;
}

export const decodeAudio = (track: AudioTrack, data: Uint8Array): Samples =>
  (track.tag === WAVE_FORMAT_PCM ? decodePcm(track, data) : decodeAdpcm(track, data));

/** Length of a track in samples of one channel */
export function trackSamples(track: AudioTrack): number {
  const bytes = track.chunks.reduce((sum, chunk) => sum + chunk.length, 0), whole = Math.floor(bytes / track.blockAlign);
  if (track.tag === WAVE_FORMAT_PCM) return whole;
  const perBlock = (length: number) => Math.max(0, 2 + Math.floor(((length - ADPCM_BLOCK_HEADER * track.channels) * 2) / track.channels));
  const rest = bytes % track.blockAlign;
  return whole * perBlock(track.blockAlign) + (rest > ADPCM_BLOCK_HEADER * track.channels ? perBlock(rest) : 0);
}

/** Plays a track in pieces, so that a long one need not be decoded at once */
export class AudioPlayer {
  private readonly data: Uint8Array;
  /** When the track was at 0, by the clock of the AudioContext; pieces placed by another clock leave gaps */
  private origin = 0;
  private readonly playing = new Set<AudioBufferSourceNode>();
  private timer: ReturnType<typeof setInterval> | null = null;

  private readonly output: GainNode;

  constructor(private readonly ctx: AudioContext, private readonly track: AudioTrack) {
    this.output = ctx.createGain();
    this.output.connect(ctx.destination);
    this.data = new Uint8Array(track.chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let at = 0;
    for (const chunk of track.chunks) { this.data.set(chunk, at); at += chunk.length; }
  }

  /** 1 is the volume of the recording */
  set volume(value: number) { this.output.gain.value = value; }

  /** `position` is the time in the track, in seconds, that is heard now */
  play(position: number): void {
    this.stop();
    const { ctx, track, data } = this;
    if (ctx.state === 'suspended') void ctx.resume();
    const samplesPerBlock = decodeAudio(track, data.subarray(0, track.blockAlign))[0].length;
    if (!samplesPerBlock) return;
    const blocks = Math.max(1, Math.ceil((PIECE_SECONDS * track.sampleRate) / samplesPerBlock));
    const piece = blocks * track.blockAlign, seconds = (blocks * samplesPerBlock) / track.sampleRate;
    const start = performance.now() / 1000 - position; // when the track was at 0
    let next = Math.floor(position / seconds);
    this.origin = ctx.currentTime - position;
    const fill = (): void => {
      if (next * piece >= data.length) return this.endTimer();
      if (ctx.state !== 'running') return;
      const now = performance.now() / 1000 - start;
      if (Math.abs(ctx.currentTime - this.origin - now) > MAX_DRIFT_SECONDS) this.origin = ctx.currentTime - now;
      while (next * seconds < now + AHEAD_SECONDS && next * piece < data.length) {
        this.schedule(data.subarray(next * piece, (next + 1) * piece), next * seconds + this.origin - ctx.currentTime);
        next++;
      }
    };
    this.timer = setInterval(fill, FILL_INTERVAL_MS);
    fill();
  }

  private schedule(data: Uint8Array, delay: number): void {
    const { ctx, track } = this, samples = decodeAudio(track, data);
    const length = samples[0].length;
    if (!length || delay + length / track.sampleRate <= 0) return;
    const buffer = ctx.createBuffer(track.channels, length, track.sampleRate);
    samples.forEach((channel, i) => buffer.copyToChannel(channel, i));
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.output);
    source.onended = () => this.playing.delete(source);
    source.start(ctx.currentTime + Math.max(0, delay), Math.max(0, -delay));
    this.playing.add(source);
  }

  private endTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  stop(): void {
    this.endTimer();
    for (const source of this.playing) source.stop();
    this.playing.clear();
  }
}
const MAX_DRIFT_SECONDS = 0.1, PIECE_SECONDS = 1, AHEAD_SECONDS = 2, FILL_INTERVAL_MS = 250;
