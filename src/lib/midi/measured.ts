// What real instruments sound like, as numbers: how strong every partial and the noise around it are, and how both change.
// `public/midi/instruments.json` holds them, measured from recordings that are free for every use: the University of Iowa
// Electronic Music Studios, and the public domain (CC0) libraries of Versilian Studios, Karoryfer Samples and FreePats.

/** Measured note: key, 1 (soft) to 3 (loud), stiffness of a string or the ratios of the partials, levels of partials and of noise */
type Row = [key: number, force: number, partials: number | number[], levels: string, noise: string];
interface File { tones: Record<string, Row[]>; drums: Record<string, Row[]> }

export interface Measured {
  /** Fractional MIDI key at which it was recorded */
  key: number;
  force: number;
  stiffness: number;
  /** Partials that are not harmonics, as multiples of the pitch (Hz for drums) */
  ratios: number[] | null;
  /** dB by partial and time; the partials are those of `SLOTS` when they are harmonics */
  levels: Float32Array[];
  /** dB by band and time */
  noise: Float32Array[];
}

/** Seconds at which the levels hold. The last one of a sustained sound is how it goes on */
export const STRUCK_TIMES = [0.002, 0.006, 0.011, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12];
export const SUSTAINED_TIMES = [0.002, 0.01, 0.022, 0.045, 0.09, 0.18, 0.33, 0.5];

/** The harmonics whose levels are measured: all the low ones, and further apart the higher they are */
export const SLOTS: number[] = Array.from({ length: 12 }, (_, i) => i + 1);
while (SLOTS[SLOTS.length - 1] < 140) {
  const last = SLOTS[SLOTS.length - 1];
  SLOTS.push(Math.max(last + 1, Math.round(last * 1.13)));
}

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const DB_PER_STEP = 1.5;
export const SILENCE = -94.5;
export const BANDS = 14;

function decode(text: string, columns: number): Float32Array[] {
  return Array.from({ length: text.length / columns }, (_, row) =>
    Float32Array.from({ length: columns }, (_, i) => SILENCE + DIGITS.indexOf(text[row * columns + i]) * DB_PER_STEP));
}

const read = ([key, force, partials, levels, noise]: Row): Measured => {
  const columns = noise.length / BANDS, free = Array.isArray(partials);
  return { key, force, stiffness: free ? 0 : partials, ratios: free ? partials : null, levels: decode(levels, columns), noise: decode(noise, columns) };
};

export class Measurements {
  private readonly read = new Map<string, Measured[]>();

  constructor(private readonly file: File) {}

  private notes(kind: 'tones' | 'drums', name: string): Measured[] {
    const id = `${kind} ${name}`;
    let notes = this.read.get(id);
    if (!notes) this.read.set(id, notes = (this.file[kind][name] ?? []).map(read));
    return notes;
  }

  /** How a drum sounds when it is struck with a force of 0 to 1 */
  drum(name: string, force: number): Measured | null {
    const notes = this.notes('drums', name);
    return notes.length ? between(notes, 0, force) : null;
  }

  /** How an instrument sounds on a key, when it is played with a force of 0 to 1 */
  tone(name: string, key: number, force: number): Measured {
    const notes = this.notes('tones', name);
    if (!notes.length) throw new Error(`No measurements of ${name}`);
    return between(notes, key, force);
  }
}

const SOFT = 1, LOUD = 3;
/** How much darker the softest notes are, in dB for every octave above the pitch, where only loud ones were measured */
const SOFT_TILT = 4;

function between(notes: Measured[], key: number, force: number): Measured {
  const at = (level: number): Measured | null => atKey(notes.filter(n => n.force === level), key);
  const soft = at(SOFT), middle = at(2), loud = at(LOUD);
  if (loud && middle && soft) return force < 0.5 ? mix(soft, middle, force * 2) : mix(middle, loud, force * 2 - 1);
  if (loud && soft) return mix(soft, loud, force);
  const only = (loud ?? middle ?? soft)!, lowest = only.ratios?.[0] ?? 1;
  const tilt = (row: Float32Array, i: number) => {
    const octaves = Math.log2(only.ratios ? only.ratios[i] / lowest : SLOTS[i]);
    return row.map(dB => dB - (1 - force) * SOFT_TILT * octaves);
  };
  return { ...only, levels: only.levels.map(tilt) };
}

function atKey(notes: Measured[], key: number): Measured | null {
  if (!notes.length) return null;
  const sorted = [...notes].sort((a, b) => a.key - b.key), above = sorted.findIndex(n => n.key >= key);
  if (above === 0) return sorted[0];
  if (above < 0) return sorted[sorted.length - 1];
  const low = sorted[above - 1], high = sorted[above];
  return mix(low, high, (key - low.key) / (high.key - low.key));
}

/** Between two measurements. Partials that are not harmonics do not correspond, so then it is the nearer one */
function mix(a: Measured, b: Measured, part: number): Measured {
  if (a.ratios || b.ratios) return part < 0.5 ? a : b;
  const rows = (from: Float32Array[], to: Float32Array[]) => Array.from({ length: Math.max(from.length, to.length) }, (_, i) =>
    (from[i] && to[i] ? from[i].map((dB, t) => dB + (to[i][t] - dB) * part) : from[i] ?? to[i]));
  return {
    key: a.key + (b.key - a.key) * part, force: a.force, ratios: null,
    stiffness: a.stiffness && b.stiffness ? a.stiffness * (b.stiffness / a.stiffness) ** part : part < 0.5 ? a.stiffness : b.stiffness,
    levels: rows(a.levels, b.levels), noise: rows(a.noise, b.noise),
  };
}
