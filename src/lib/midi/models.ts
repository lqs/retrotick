// How instruments vibrate, as a few physical constants each. A string has modes whose strength follows from where and with
// what it is plucked, whose decay follows from friction in the air and in the string, and which a body radiates more or less
// well. A bow, lips, a reed or a voice give a regular pulse that goes through the resonances of the body. Bars, bells and
// skins are described by their modes. `public/midi/instruments.json` holds the constants. There are no recordings in it: they
// were chosen so that the models come close to real instruments, for which recordings that are free for every use (CC0 and
// the University of Iowa Electronic Music Studios) were the yardstick.

/** How one note vibrates */
export interface Model {
  key: number;
  force: number;
  /** Frequencies of modes that are not harmonics, as multiples of the pitch (Hz for drums), and their levels in dB by time */
  ratios: number[] | null;
  levels: Float32Array[];
  /** dB of a harmonic by time */
  partial: (k: number) => Float32Array;
  stiffness: number;
  /** dB by band and time */
  noise: Float32Array[];
}

/** Seconds at which the levels hold. The last one of a sustained sound is how it goes on */
export const STRUCK_TIMES = [0.002, 0.006, 0.011, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12];
export const SUSTAINED_TIMES = [0.002, 0.01, 0.022, 0.045, 0.09, 0.18, 0.33, 0.5];
export const SILENCE = -94.5, BANDS = 14;

// --- Constants ---

const BODY = ['f0', 'w0', 'g0', 'f1', 'w1', 'g1', 'f2', 'w2', 'g2', 'f3', 'w3', 'g3', 'f4', 'w4', 'g4'] as const;
/** In the order of the file. The pitch dependence is always by octave, from middle C */
const STRING = [
  'rings', 'ringSlope', // seconds until the fundamental is 60 dB weaker
  'damp', 'dampPower', // how much sooner the high modes die away
  'at', 'atSlope', // where the string is plucked, as a part of its length
  'slope', 'soft', 'loud', // fall of the spectrum, and Hz up to which a soft and a hard finger excite it
  'second', 'longer', // the swing along the soundboard: dB, and how much longer it lasts
  'hit', 'hitMs', // the stroke itself
  ...BODY,
] as const;
const HELD = [
  'at', 'atSlope', 'comb', // the bow on the string: where, and how much that weakens its harmonics
  'slope', 'soft', 'loud',
  'even', 'evenTop', // dB by which a tube that is closed at one end weakens the even harmonics, and Hz up to which
  'rise', 'riseSlope', // seconds until the sound is there at 500 Hz, and the change by octave
  'bright', ...BODY,
] as const;
type Body = Record<(typeof BODY)[number], number>;
type StringConstants = Record<(typeof STRING)[number], number>;
type HeldConstants = Record<(typeof HELD)[number], number>;
/** Changes to an instrument: another plectrum, a thicker string; `size` of the body, 1 as it is */
export type Changes = Partial<StringConstants & HeldConstants> & { size?: number };

/** Key, force from 1 to 3, then ratio, dB, seconds to fall by 60 dB, dB of a slow part and ms to rise for each mode; the same without ratio for each noise band */
type ModesRow = [key: number, force: number, modes: number[], noise: number[]];
interface File {
  strings: Record<string, [constants: number[], noise: number[], stiffness: [number, number]]>;
  held: Record<string, [constants: number[], noise: number[]]>;
  modal: Record<string, ModesRow[]>;
  drums: Record<string, ModesRow[]>;
}

const named = <T>(names: readonly string[], values: number[], changes: Changes): T & Body =>
  ({ ...Object.fromEntries(names.map((name, i) => [name, values[i]])), ...changes }) as T & Body;
const dB = (gain: number): number => 20 * Math.log10(gain);
const hzOf = (key: number): number => 440 * 2 ** ((key - 69) / 12);
const MIDDLE_C = 60, SLOW_MODES = 4;

/** dB with which a body radiates a frequency: a few broad resonances, and many narrow ones that differ from body to body */
function radiation(body: Body, size: number, seed: number): (hz: number) => number {
  const peaks = [0, 1, 2, 3, 4].map(i => [body[`f${i}` as 'f0'], body[`w${i}` as 'w0'], body[`g${i}` as 'g0']]);
  return hz => {
    const octave = Math.log2(hz * size);
    let level = 1.5 * (Math.sin(octave * 11.3 + seed) + Math.sin(octave * 23.7 + seed * 2) + Math.sin(octave * 41 + seed * 3));
    for (const [at, width, gain] of peaks) level += gain * Math.exp(-(((octave - Math.log2(at)) / width) ** 2));
    return level;
  };
}
const seedOf = (name: string): number => [...name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 997, 7);
const combOf = (k: number, at: number): number => Math.sin(Math.PI * k * Math.min(0.5, at)) ** 2 + 0.03;

/** dB of something that rings, over time */
export function ringing(level: number, seconds: number, slow: number, riseMs: number): Float32Array {
  const fall = Math.log(1000) / seconds, share = 10 ** (slow / 20);
  return Float32Array.from(STRUCK_TIMES, t => {
    const rise = riseMs ? dB(1 - Math.exp((-t * 1000) / riseMs) + 1e-4) : 0;
    return Math.max(SILENCE, level + rise + dB((1 - share) * Math.exp(-fall * t) + share * Math.exp((-fall * t) / SLOW_MODES) + 1e-7));
  });
}
const columns = (values: number[], width: number): number[][] => Array.from({ length: values.length / width }, (_, i) => values.slice(i * width, (i + 1) * width));

/** The strongest harmonic is at 0 dB, and the noise is as strong as it is next to it */
function level(partial: (k: number) => Float32Array, noise: Float32Array[]): Pick<Model, 'partial' | 'noise'> {
  let most = -Infinity;
  for (let k = 1; k <= 16; k++) most = Math.max(most, ...partial(k));
  return { partial: k => partial(k).map(value => value - most), noise: noise.map(row => row.map(value => value - most)) };
}

export class Models {
  constructor(private readonly file: File) {}

  /** How an instrument sounds on a key, when it is played with a force of 0 to 1 */
  tone(name: string, key: number, force: number, changes: Changes = {}): Model {
    if (name === 'piano') return this.piano(key, force, changes);
    if (this.file.strings[name]) return this.string(name, key, force, changes);
    if (this.file.held[name]) return this.held(name, key, force, changes);
    const rows = this.file.modal[name];
    if (!rows) throw new Error(`No instrument ${name}`);
    const near = Math.min(...rows.map(([at]) => Math.abs(at - key)));
    return nearest(rows.filter(([at]) => Math.abs(at - key) <= near + 1), force);
  }

  /** How a drum sounds when it is struck with a force of 0 to 1 */
  drum(name: string, force: number): Model {
    const rows = this.file.drums[name];
    if (!rows) throw new Error(`No drum ${name}`);
    return nearest(rows, force);
  }

  /** The strings of a piano are wound at the bottom and short at the top; each register goes over into the next */
  private piano(key: number, force: number, changes: Changes): Model {
    const [low, high, limit] = key < 58 ? ['pianoL', 'pianoM', 45] : ['pianoM', 'pianoH', 71];
    const part = Math.min(1, Math.max(0, (key - (limit as number) + 5) / 10));
    const a = this.string(low as string, key, force, changes), b = this.string(high as string, key, force, changes);
    const between = (from: Float32Array, to: Float32Array): Float32Array => from.map((value, i) => value + (to[i] - value) * part);
    return { ...a, stiffness: (a.stiffness || 1e-5) ** (1 - part) * (b.stiffness || 1e-5) ** part, partial: k => between(a.partial(k), b.partial(k)), noise: a.noise.map((row, i) => between(row, b.noise[i])) };
  }

  private string(name: string, key: number, force: number, changes: Changes): Model {
    const [values, noise, [stiff, stiffSlope]] = this.file.strings[name], c = named<StringConstants>(STRING, values, changes);
    const hz = hzOf(key), octave = (key - MIDDLE_C) / 12, stiffness = stiff * 2 ** (stiffSlope * octave), body = radiation(c, changes.size ?? 1, seedOf(name));
    const fall = Math.log(1000) / (c.rings * 2 ** (-c.ringSlope * octave)), at = c.at * 2 ** (c.atSlope * octave), top = c.soft * (c.loud / c.soft) ** force, share = 10 ** (c.second / 20);
    const partial = (k: number): Float32Array => {
      const own = k * hz * Math.sqrt(1 + stiffness * k * k), friction = fall * (1 + c.damp * (own / 1000) ** c.dampPower);
      const start = dB(Math.sqrt(combOf(k, at))) - c.slope * dB(k) - dB(Math.E) * (own / top) + body(own);
      return Float32Array.from(STRUCK_TIMES, t => start + dB((1 - share) * Math.exp(-friction * t) + share * Math.exp((-friction * t) / c.longer) + 1e-7) + c.hit * Math.exp((-t * 1000) / c.hitMs));
    };
    const rows = columns(noise, 4).map(([loudness, seconds, slow, rise]) => ringing(loudness, seconds, slow, rise));
    return { key, force, ratios: null, levels: [], stiffness, ...level(partial, rows) };
  }

  private held(name: string, key: number, force: number, changes: Changes): Model {
    const [values, noise] = this.file.held[name], c = named<HeldConstants>(HELD, values, changes);
    const hz = hzOf(key), octave = (key - MIDDLE_C) / 12, body = radiation(c, changes.size ?? 1, seedOf(name)), at = c.at * 2 ** (c.atSlope * octave), top = c.soft * (c.loud / c.soft) ** force;
    const partial = (k: number): Float32Array => {
      const own = k * hz, rise = c.rise * (own / 500) ** c.riseSlope;
      const steady = 10 * Math.log10(1 - c.comb + c.comb * combOf(k, at)) - c.slope * dB(k) - dB(Math.E) * (own / top) + (c.bright * octave * Math.log2(k)) / 2 - (k % 2 ? 0 : c.even * Math.exp(-own / c.evenTop)) + body(own);
      return Float32Array.from(SUSTAINED_TIMES, t => steady + dB(1 - Math.exp((-t * 2.5) / rise) + 1e-4));
    };
    const rows = columns(noise, 2).map(([steady, start]) => Float32Array.from(SUSTAINED_TIMES, t => steady + start * Math.exp(-t / 0.03)));
    return { key, force, ratios: null, levels: [], stiffness: 0, ...level(partial, rows) };
  }
}

/** How much darker soft strokes are than the model, in dB for every octave above the lowest mode and for each force */
const SOFT_TILT = 4;

/** The stroke whose force is nearest; a softer one than that is darker */
function nearest(rows: ModesRow[], force: number): Model {
  const wanted = 1 + force * 2, [key, own, modes, noise] = rows.reduce((best, row) => (Math.abs(row[1] - wanted) < Math.abs(best[1] - wanted) ? row : best));
  const list = columns(modes, 5), softer = Math.max(0, own - wanted) / 2, lowest = list[0]?.[0] ?? 1;
  return {
    key, force: own, stiffness: 0, ratios: list.map(([ratio]) => ratio), partial: () => new Float32Array(STRUCK_TIMES.length).fill(SILENCE),
    levels: list.map(([ratio, loudness, seconds, slow, rise]) => ringing(loudness - softer * SOFT_TILT * Math.log2(ratio / lowest), seconds, slow, rise)),
    noise: columns(noise, 4).map(([loudness, seconds, slow, rise], band) => ringing(loudness - softer * band, seconds, slow, rise)),
  };
}
