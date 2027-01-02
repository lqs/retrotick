// The last touch: how strong the registers of an instrument are against each other, as a sound engineer sets them for a mix.
// The models come out as a microphone next to the instrument hears it; here each finds its place beside the others.
import { normalize, RATE, type Wave } from './waves';

/** dB below 200 Hz, around 450 Hz, 1100 Hz and 2500 Hz, and above 5500 Hz */
export type Voicing = [bass: number, low: number, middle: number, presence: number, air: number];

const BASS = 200, AIR = 5500, MIDDLES = [450, 1100, 2500], WIDTH = 0.8;

interface Filter { b0: number; b1: number; b2: number; a1: number; a2: number }

/** Filters after Robert Bristow-Johnson's equalizer formulas */
function filterOf(kind: 'low' | 'high' | 'peak', hz: number, dB: number): Filter {
  const A = 10 ** (dB / 40), w = (2 * Math.PI * hz) / RATE, cos = Math.cos(w);
  const alpha = kind === 'peak' ? Math.sin(w) / (2 * WIDTH) : Math.sin(w) / Math.SQRT2;
  if (kind === 'peak') {
    const a0 = 1 + alpha / A;
    return { b0: (1 + alpha * A) / a0, b1: (-2 * cos) / a0, b2: (1 - alpha * A) / a0, a1: (-2 * cos) / a0, a2: (1 - alpha / A) / a0 };
  }
  const side = kind === 'low' ? 1 : -1, root = 2 * Math.sqrt(A) * alpha, a0 = A + 1 + side * (A - 1) * cos + root;
  return {
    b0: (A * (A + 1 - side * (A - 1) * cos + root)) / a0, b1: (side * 2 * A * (A - 1 - side * (A + 1) * cos)) / a0, b2: (A * (A + 1 - side * (A - 1) * cos - root)) / a0,
    a1: (-side * 2 * (A - 1 + side * (A + 1) * cos)) / a0, a2: (A + 1 + side * (A - 1) * cos - root) / a0,
  };
}

function run(data: Float32Array, { b0, b1, b2, a1, a2 }: Filter, loopStart: number): void {
  let s1 = 0, s2 = 0;
  // What loops from the beginning has to start as if it had gone on for a while
  for (let i = loopStart === 0 ? data.length - Math.min(data.length, RATE >> 2) : data.length; i < data.length; i++) {
    const value = data[i], out = b0 * value + s1;
    s1 = b1 * value - a1 * out + s2; s2 = b2 * value - a2 * out;
  }
  for (let i = 0; i < data.length; i++) {
    const value = data[i], out = b0 * value + s1;
    s1 = b1 * value - a1 * out + s2; s2 = b2 * value - a2 * out;
    data[i] = out;
  }
}

export function voiced(wave: Wave, voicing: Voicing | undefined): Wave {
  if (!voicing) return wave;
  const [bass, low, middle, presence, air] = voicing, filters = [filterOf('low', BASS, bass), ...[low, middle, presence].map((dB, i) => filterOf('peak', MIDDLES[i], dB)), filterOf('high', AIR, air)];
  const { data, right } = wave;
  for (const side of [data, right]) if (side) for (const filter of filters) run(side, filter, wave.loop ? Math.round((wave.loopStart ?? 0) * RATE) : -1);
  normalize(data, right);
  return wave;
}

/** By tone */
const VOICING: Record<number, Voicing> = {
  0: [5, -4, -5, 0, 12], 1: [11, 1, 0, 0, 0], 2: [0, -9, -11, -5, 12], 3: [-1, 0, -13, 1, 0], 4: [12, 0, -10, -15, -9], 5: [5, -5, 0, 3, -3],
  6: [5, -5, 0, 5, -4], 7: [0, 6, 0, 0, -5], 8: [-4, 0, 3, 0, 6], 9: [-15, 0, -4, 1, 0], 10: [3, 6, -5, 0, 0], 11: [9, 8, -15, -9, 0],
  12: [0, -9, 0, 10, 0], 14: [-6, 6, 0, 0, 0], 15: [12, 0, 1, -8, -15], 16: [0, 0, 0, 6, 9], 17: [0, 0, -6, 1, 0], 18: [12, 1, -1, -9, -15],
  19: [11, 0, -8, 0, 1], 20: [-10, 0, 5, 5, -1], 21: [-9, 0, 0, 5, 0], 22: [0, 0, 4, 1, 0], 23: [0, 4, 0, 0, 0], 24: [3, -8, 0, 0, 3],
  25: [0, -6, -9, 5, 12], 26: [0, 5, 6, -8, 0], 27: [-15, 0, 1, 5, 12], 28: [0, 10, 0, 0, -4], 29: [-14, -5, 0, 5, 9], 30: [0, 0, -1, 8, 12],
  31: [-4, 8, 0, 0, 0], 32: [-6, -1, 3, 12, 0], 33: [-1, 1, -5, 0, 0], 34: [0, 0, -3, 3, 0], 36: [-3, -9, -5, 0, 12], 37: [6, -10, -3, 0, 8],
  38: [1, 3, 0, -9, 0], 39: [5, 5, -1, -1, 0], 41: [0, -1, -5, 9, 0], 42: [-11, -3, 0, 0, 0], 43: [-14, 0, -5, 5, 1], 44: [6, 0, 0, 0, 0],
  45: [6, 0, -3, 0, 0], 46: [6, -3, 5, 0, 0], 47: [0, -8, 0, 0, 5], 48: [9, 0, 0, 0, -1], 50: [0, 5, 0, 0, -10], 51: [1, -3, 0, 0, 0],
  52: [0, 8, 3, 0, 0], 53: [11, -5, -13, 0, 0], 54: [1, -6, -9, -4, 9], 55: [-3, 0, -1, 8, 12], 56: [-4, 3, -3, 1, 0], 57: [0, 0, -1, 8, 0],
  58: [0, 0, 0, 12, 0], 59: [0, -5, 0, -5, 12], 60: [0, -3, 1, 8, 0], 61: [-5, -4, -5, 5, 5], 62: [0, 0, -3, 0, -6], 63: [0, 0, 1, -6, -9],
  64: [0, 3, 0, 5, -3], 65: [-1, -9, -3, 5, 3], 66: [-9, -9, 0, 0, 3], 67: [-15, 0, -6, 6, 12], 68: [-5, 0, 3, 5, -1], 69: [-5, 0, 0, 5, 0],
  70: [0, 0, 6, 10, 0], 71: [0, -3, 12, 0, 0], 72: [1, 0, 9, -5, -1], 73: [0, 8, -5, 3, 0], 74: [-5, 0, 0, 0, 0], 75: [0, 5, 0, 0, -4],
  77: [0, 0, 4, 0, 0], 79: [12, -13, -10, -15, -15], 80: [3, 0, 0, 0, 0], 81: [4, 5, -1, -3, 0], 82: [4, 6, -6, 0, 0], 83: [3, 0, -5, 5, -5],
  84: [-6, 6, 0, 0, 0], 85: [12, 10, -11, -1, -15], 86: [5, 0, 0, 0, 0], 87: [1, 4, 0, -1, 0], 88: [0, 0, -4, 0, 10], 89: [-8, 0, 0, -3, 0],
  90: [-3, 0, 0, -6, 1], 91: [0, 0, -13, 0, 0], 92: [-6, 5, -5, -1, 0], 93: [-3, 3, 1, 0, -6], 94: [10, 0, -1, 5, 0], 95: [0, 3, 6, -8, 0],
  96: [12, 0, -15, 0, 0], 97: [0, 0, 8, -8, -5], 98: [12, -4, 1, -5, 0], 99: [8, 0, 0, -3, 0], 100: [4, 0, -5, 0, 0], 101: [0, -3, -11, 0, 0],
  102: [3, 12, -1, -15, -8], 103: [10, 5, 0, -3, -15], 104: [0, -6, 0, 0, -1], 106: [-15, -6, 12, 12, 0], 107: [-3, 3, 10, -3, -3],
  108: [3, -15, 5, -13, 0], 109: [6, 3, 0, -5, -1], 110: [-1, 0, 4, 0, -3], 111: [1, 5, -1, -11, -11], 112: [0, 12, 0, -4, -15],
  113: [-6, 0, 3, 5, 0], 114: [0, 9, 5, -3, 0], 115: [-15, 12, 0, 0, 1], 116: [12, -1, -6, -8, 0], 117: [12, -9, -6, 0, 0], 119: [-11, -3, -5, 0, 5],
  120: [0, 0, 1, 5, -4], 121: [0, 0, 12, -5, -15], 122: [-6, -5, 0, 5, 0], 125: [0, 3, 0, -1, -6], 126: [-6, 1, 3, 3, -6], 127: [-15, 0, 0, 3, 0],
};
/** By key of the standard set */
export const DRUM_VOICING: Record<number, Voicing> = {
  27: [6, -10, -14, -1, 1], 28: [5, 0, -6, -5, -3], 29: [11, 0, -10, -9, -15], 30: [12, 0, -15, -14, -15], 31: [-4, -15, -5, -3, 12],
  35: [12, -5, -3, 10, 11], 36: [3, -13, -10, 12, 3], 37: [-1, -9, -1, 6, 3], 38: [5, -15, -4, 0, 8], 39: [11, 0, 10, 0, 4], 40: [9, -5, -10, 5, 11],
  41: [0, -15, 0, 1, 12], 42: [-15, -4, -1, -4, 8], 43: [-1, -15, -1, 0, 12], 44: [-15, -11, -4, 0, 12], 45: [0, -13, -1, 0, 12],
  46: [-8, -11, 0, -4, 8], 47: [5, -9, -3, 0, 12], 48: [3, -6, -6, 0, 12], 49: [-10, -6, 1, -5, 5], 50: [0, -10, -15, -5, 0],
  51: [-15, -6, -4, -4, 6], 52: [0, -15, 6, 5, 0], 53: [-15, -1, 0, 0, 8], 54: [12, 0, -3, 0, 0], 55: [-15, -6, 0, -4, 5], 56: [9, 6, -5, 0, 0],
  57: [-15, -13, 6, -13, 12], 58: [0, -11, 0, -6, 5], 59: [-15, -5, -5, 0, 5], 60: [-15, -10, 12, 10, 3], 61: [-8, 12, -10, 5, 0],
  62: [-15, 0, 12, 9, 12], 63: [-8, 12, 0, 0, 10], 64: [4, 5, -5, -3, -1], 65: [-15, 6, 6, 12, 11], 66: [-1, 3, 5, 8, 8], 67: [-3, -15, 0, 0, 5],
  68: [0, -11, 0, 8, 0], 69: [-3, -1, -15, 10, 0], 70: [3, 1, -9, -5, 5], 71: [0, 0, 5, -8, 0], 72: [0, 0, 6, -3, 6], 73: [-3, -4, -14, 1, 9],
  74: [-6, -4, -5, 0, 5], 75: [0, 0, 12, 4, 0], 76: [-13, -11, 12, -13, 11], 77: [-10, 9, 3, -1, 6], 80: [12, 1, 0, -5, -15], 81: [12, 0, 4, -9, 0],
  82: [0, 1, -6, -11, 5], 83: [0, 0, 10, 0, 0], 84: [0, 0, 9, -6, 5], 85: [6, -10, 0, 0, 3], 86: [0, 12, 12, 0, -1], 87: [-5, 10, 6, 1, -3],
};

/** Variations that are built in another way than the tone of their program */
const DIFFERENT = new Set([[4, 24], [14, 8], [14, 9], [24, 8], [25, 16], [31, 8], [38, 1], [38, 8], [39, 8], [39, 16], [107, 8], [118, 8]].map(([program, variation]) => program + 128 * variation));
const EFFECTS_FROM = 115;

export function voicingOf(tone: number): Voicing | undefined {
  const program = tone % 128;
  return VOICING[tone] ?? (tone === program || program < EFFECTS_FROM && !DIFFERENT.has(tone) ? VOICING[program] : undefined);
}
