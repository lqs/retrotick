// Sounds whose pitch, loudness and brightness move along lines that are given by a few points
import { addNoise, createRandom, normalize, RATE, type Formant, type NoiseBurst, type Wave } from './waves';

const TAU = 2 * Math.PI, TOP_HZ = 16000;
/** Samples for which everything changes evenly */
const BLOCK = 32;

/** Seconds and value, in the order of time */
export type Line = [seconds: number, value: number][];

export const along = (line: Line, t: number): number => {
  let i = 1;
  while (i < line.length - 1 && line[i][0] < t) i++;
  if (line.length === 1 || t <= line[0][0]) return line[0][1];
  const [from, a] = line[i - 1], [to, b] = line[i];
  return t >= to ? b : a + ((b - a) * (t - from)) / (to - from);
};

export interface Glide {
  hz: Line;
  /** dB */
  level: Line;
  /** dB of each harmonic, or how many dB each octave is weaker */
  harmonics: number[] | number;
  /** Resonances that stay where they are while the pitch moves */
  formants?: Formant[];
  /** How unsteady the pitch is, in cents, as with a rough voice or a stick that grips and slips */
  rough?: number;
  /** Seconds at which it starts */
  start?: number;
  gain?: number;
}

const formantDb = (formants: Formant[], hz: number): number =>
  formants.reduce((sum, [at, octaves, dB]) => sum + dB * Math.exp(-((Math.log2(hz / at) / octaves) ** 2)), 0);

export function addGlide(data: Float32Array, random: () => number, { hz, level, harmonics, formants = [], rough = 0, start = 0, gain = 1 }: Glide): void {
  const first = Math.round(start * RATE), size = Math.min(data.length - first, Math.ceil(level[level.length - 1][0] * RATE)), blocks = Math.ceil(size / BLOCK);
  const pitches = new Float32Array(blocks + 1);
  let wobble = 0;
  for (let b = 0; b <= blocks; b++) {
    wobble += 0.12 * ((random() * 2 - 1) * 3 - wobble);
    pitches[b] = along(hz, (b * BLOCK) / RATE) * 2 ** ((wobble * rough) / 1200);
  }
  const lowest = pitches.reduce((a, b) => Math.min(a, b)), count = typeof harmonics === 'number' ? Math.min(60, Math.floor(TOP_HZ / lowest)) : harmonics.length;
  for (let k = 1; k <= count; k++) {
    const own = typeof harmonics === 'number' ? -harmonics * Math.log2(k) : harmonics[k - 1];
    const gainAt = (b: number): number => {
      const at = pitches[b] * k;
      return at > TOP_HZ ? 0 : gain * 10 ** ((own + formantDb(formants, at) + along(level, (b * BLOCK) / RATE)) / 20);
    };
    let phase = random() * TAU, now = 0;
    for (let b = 0; b < blocks; b++) {
      const next = gainAt(b + 1), change = (next - now) / BLOCK, turn = (TAU * k * pitches[b]) / RATE;
      for (let i = first + b * BLOCK, end = Math.min(first + size, i + BLOCK); i < end; i++) { data[i] += Math.sin(phase) * now; now += change; phase += turn; }
      now = next;
    }
  }
}

/** Glides and bursts of noise together, and what is done to them at the end */
export function compose(seconds: number, glides: Glide[], bursts: NoiseBurst[] = [], finish?: (data: Float32Array, random: () => number) => void): Wave {
  const data = new Float32Array(Math.ceil(seconds * RATE)), random = createRandom(data.length + glides.length * 7 + bursts.length);
  for (const glide of glides) addGlide(data, random, glide);
  for (const burst of bursts) addNoise(data, random, burst);
  finish?.(data, random);
  const fade = Math.min(data.length, 400);
  for (let i = 0; i < fade; i++) data[data.length - 1 - i] *= i / fade;
  return { data: normalize(data), hz: 0, loop: false };
}

/** The echoes of a room, mixed in. Its tail is cut off after `seconds`, as on the drums of the eighties */
export function inRoom({ data, right, ...rest }: Wave, seconds: number, wet: number): Wave {
  const size = data.length + Math.round(seconds * RATE), sides = [data, right ?? data].map((dry, side) => {
    const out = new Float32Array(size), sum = new Float32Array(size);
    for (const ms of side ? [23.1, 27.9, 33.7, 38.3, 43.1] : [22.3, 28.7, 32.9, 39.1, 42.3]) {
      const delay = Math.round((ms * RATE) / 1000), back = 10 ** ((-3 * ms) / 1000 / (seconds * 1.6)), line = new Float32Array(delay);
      let low = 0;
      for (let i = 0, at = 0; i < size; i++) {
        const heard = line[at];
        low += 0.45 * (heard - low);
        line[at] = (dry[i] ?? 0) + low * back;
        if (++at === delay) at = 0;
        sum[i] += heard * 0.3;
      }
    }
    for (let i = 0; i < size; i++) out[i] = (dry[i] ?? 0) + wet * sum[i];
    const fade = Math.round(Math.min(size / 2, 0.05 * RATE));
    for (let i = 0; i < fade; i++) out[size - 1 - i] *= i / fade;
    return out;
  });
  normalize(sides[0], sides[1]);
  return { ...rest, data: sides[0], right: sides[1] };
}
