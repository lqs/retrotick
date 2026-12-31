// Turns measurements into sound: every partial is an oscillator of its own, and noise in bands makes up the rest.
import { BANDS, SILENCE, SLOTS, STRUCK_TIMES, SUSTAINED_TIMES, type Measured } from './measured';
import { createRandom, normalize, RATE, type Wave } from './waves';

const TAU = 2 * Math.PI;
/** Samples for which the level and pitch of a partial change evenly */
const BLOCK = 64;
const TOP_HZ = 18000;
/** Partials and noise that are weaker than this are not heard next to the strongest partial */
const INAUDIBLE = -72;
const gainOf = (dB: number): number => 10 ** (dB / 20);

/** A number that is distributed normally around 0 */
const normal = (random: () => number): number => Math.sqrt(-2 * Math.log(random() + 1e-9)) * Math.cos(TAU * random());

/** Level in dB at a time, along straight lines, as a sound that dies away has them; the last line goes on */
function levelAt(levels: Float32Array, times: number[], t: number, goesOn: boolean): number {
  const last = levels.length - 1;
  if (t <= times[0]) return levels[0];
  let i = 1;
  while (i < last && times[i] < t) i++;
  if (t > times[last] && !goesOn) return levels[last];
  const slope = (levels[i] - levels[i - 1]) / (times[i] - times[i - 1]);
  return levels[i] + (t > times[last] ? Math.min(0, slope) : slope) * (t - times[i]);
}

/** Levels of a partial between the measured ones, with the unevenness of real spectra */
function levelsOf({ levels }: Measured, k: number, random: () => number): Float32Array | null {
  const above = SLOTS.findIndex(slot => slot >= k);
  if (above < 0 || !levels[above]) return null;
  if (SLOTS[above] === k && k <= 12) return levels[above];
  const from = SLOTS[above - 1], part = Math.log(k / from) / Math.log(SLOTS[above] / from), uneven = normal(random) * 2.5;
  return levels[above].map((dB, i) => levels[above - 1][i] + (dB - levels[above - 1][i]) * part + uneven);
}

// --- Noise ---

/** Limits of the bands in Hz: 60 to 17000, all equally wide in octaves */
const bandLimit = (i: number): number => 60 * (17000 / 60) ** (i / BANDS);
const NOISE_LENGTH = 1 << 17;
const noises: Float32Array[] = [];

/** A few seconds of noise in one band, with an RMS of 1 */
function noiseOf(band: number): Float32Array {
  if (noises[band]) return noises[band];
  const random = createRandom(band + 77), data = new Float32Array(NOISE_LENGTH), low = bandLimit(band), high = bandLimit(band + 1);
  const g = Math.tan((Math.PI * Math.sqrt(low * high)) / RATE), damping = (high - low) / Math.sqrt(low * high);
  const a1 = 1 / (1 + g * (g + damping)), a2 = g * a1, states = [0, 0, 0, 0];
  // Two state variable filters in a row
  for (let i = -4096; i < NOISE_LENGTH; i++) {
    let value = random() * 2 - 1;
    for (let s = 0; s < 4; s += 2) {
      const v3 = value - states[s + 1], v1 = a1 * states[s] + a2 * v3, v2 = states[s + 1] + g * v1;
      states[s] = 2 * v1 - states[s]; states[s + 1] = 2 * v2 - states[s + 1];
      value = v1 * damping;
    }
    if (i >= 0) data[i] = value;
  }
  let sum = 0;
  for (const value of data) sum += value * value;
  const scale = 1 / Math.sqrt(sum / NOISE_LENGTH);
  return noises[band] = data.map(value => value * scale);
}

function addNoiseBands(out: Float32Array, { noise }: Measured, times: number[], random: () => number, struck: boolean, change = 0): void {
  noise.forEach((levels, band) => {
    if (Math.max(...levels) < INAUDIBLE) return;
    const source = noiseOf(band), offset = Math.floor(random() * NOISE_LENGTH);
    // Levels are those of a partial with the same power
    let gain = gainOf(levels[0] + change) * Math.SQRT1_2;
    for (let start = 0; start < out.length; start += BLOCK) {
      const dB = levelAt(levels, times, (start + BLOCK) / RATE, struck);
      if (struck && dB < INAUDIBLE - 15 && start / RATE > 0.1) break;
      const next = gainOf(dB + change) * Math.SQRT1_2, step = (next - gain) / BLOCK, end = Math.min(out.length, start + BLOCK);
      for (let i = start; i < end; i++) { out[i] += source[(i + offset) & (NOISE_LENGTH - 1)] * gain; gain += step; }
      gain = next;
    }
  });
}

// --- Struck and plucked sounds ---

export interface StruckOptions {
  seconds?: number;
  /** Cents between the strings that sound together */
  strings?: number;
  /** How far the partials are spread over both sides, 0 to 1; without it the sound is mono */
  spread?: number;
  /** Louder than the partials, in dB */
  noise?: number;
  /** Clipping by an overdriven amplifier; the loudspeaker then takes the highs away */
  drive?: number;
}

/** A measured sound that dies away */
export function renderStruck(measured: Measured, hz: number, { seconds = 7, strings = 0, spread = 0, noise = 0, drive = 0 }: StruckOptions = {}): Wave {
  const random = createRandom(Math.round(hz * 16) + measured.levels.length), partials: { hz: number; levels: Float32Array }[] = [];
  const top = drive ? 5000 : TOP_HZ;
  if (measured.ratios) measured.ratios.forEach((ratio, i) => { if (ratio * hz < top) partials.push({ hz: ratio * hz, levels: measured.levels[i] }); });
  else for (let k = 1; k <= SLOTS[SLOTS.length - 1]; k++) {
    const partial = k * hz * Math.sqrt((1 + measured.stiffness * k * k) / (1 + measured.stiffness)), levels = levelsOf(measured, k, random);
    if (partial > top || !levels) break;
    partials.push({ hz: partial, levels });
  }
  // The sound ends when nothing can be heard any more
  const all = [...partials.map(p => p.levels), ...measured.noise];
  let length = 0.06;
  while (length < seconds && all.some(levels => levelAt(levels, STRUCK_TIMES, length, true) > INAUDIBLE + 8)) length *= 1.15;
  const size = Math.ceil(Math.min(seconds, length) * RATE), left = new Float32Array(size), right = spread ? new Float32Array(size) : null;

  for (const partial of partials) {
    if (Math.max(...partial.levels) < INAUDIBLE) continue;
    const side = spread * (random() * 2 - 1), copies = strings ? [[-0.5, 0.75], [0.5, 0.35]] : [[0, 1]];
    for (const [detune, share] of copies) {
      const step = (TAU * partial.hz * 2 ** ((detune * strings * (0.6 + random() * 0.8)) / 1200)) / RATE, stepRe = Math.cos(step), stepIm = Math.sin(step);
      const phase = strings ? random() * 0.9 : random() * TAU, toLeft = share * Math.sqrt(1 - side), toRight = share * Math.sqrt(1 + side);
      let re = Math.cos(phase), im = Math.sin(phase), gain = 0;
      for (let start = 0; start < size; start += BLOCK) {
        const dB = levelAt(partial.levels, STRUCK_TIMES, (start + BLOCK) / RATE, true);
        if (dB < INAUDIBLE - 10 && start / RATE > 0.35) break;
        const next = gainOf(dB), change = (next - gain) / BLOCK, end = Math.min(size, start + BLOCK);
        for (let i = start; i < end; i++) {
          const value = im * gain;
          left[i] += value * toLeft;
          if (right) right[i] += value * toRight;
          gain += change;
          const turned = re * stepRe - im * stepIm;
          im = re * stepIm + im * stepRe; re = turned;
        }
        gain = next;
      }
    }
  }
  addNoiseBands(left, measured, STRUCK_TIMES, random, true, noise);
  if (right) addNoiseBands(right, measured, STRUCK_TIMES, random, true, noise);
  if (drive) overdrive(left, drive);
  const fade = Math.min(size, Math.round(size * 0.2));
  for (const data of [left, right]) if (data) for (let i = 0; i < fade; i++) data[size - 1 - i] *= i / fade;
  return finish(left, right, { hz });
}

/** An amplifier that is turned up: it evens out the level, clips, and plays through a loudspeaker of 12 inches */
function overdrive(data: Float32Array, drive: number): void {
  let envelope = 0, highPass = 0, low1 = 0, low2 = 0, low3 = 0, last = 0;
  const cone = 1 - Math.exp((-TAU * 4200) / RATE), rumble = 1 - Math.exp((-TAU * 90) / RATE);
  let loudest = 0;
  for (const value of data) loudest = Math.max(loudest, Math.abs(value));
  for (let i = 0; i < data.length; i++) {
    const value = data[i] / loudest;
    envelope = Math.max(Math.abs(value), envelope * 0.9997);
    // Tubes clip one half of the wave sooner than the other
    const pushed = (value * drive) / (0.12 + envelope ** 0.75) + 0.25, clipped = Math.tanh(pushed) - Math.tanh(0.25);
    highPass += rumble * (clipped - highPass);
    const sharp = clipped - highPass + 0.7 * (clipped - last);
    last = clipped;
    low1 += cone * (sharp - low1); low2 += cone * (low1 - low2); low3 += cone * (low2 - low3);
    data[i] = low3 * Math.min(1, envelope * 25);
  }
}

// --- Sustained sounds ---

export interface SustainedOptions {
  /** Players on each side; without it there is one, in the middle */
  players?: number;
  /** How far the players are out of tune, in cents */
  apart?: number;
  /** Vibrato: cents, times a second, seconds until it sets in */
  vibrato?: number;
  rate?: number;
  delay?: number;
  /** How much the resonances of the body make the level of each harmonic follow the vibrato, in dB */
  shimmer?: number;
  /** Slow changes that no player can avoid, in dB */
  unsteady?: number;
  /** Louder than measured, in dB */
  noise?: number;
}

/** A smooth curve that repeats after the loop, from sines with whole numbers of periods */
function wander(random: () => number, seconds: number, slowest: number, fastest: number, count: number): (t: number) => number {
  const waves = Array.from({ length: count }, () => {
    const periods = Math.max(1, Math.round((slowest + (fastest - slowest) * random()) * seconds));
    return [(TAU * periods) / seconds, random() * TAU];
  });
  const scale = Math.SQRT2 / Math.sqrt(count);
  return t => { let sum = 0; for (const [step, phase] of waves) sum += Math.sin(step * t + phase); return sum * scale; };
}

/** Blocks before the loop, which starts and ends between two blocks */
const BLOCKS_BEFORE_LOOP = 552, BEFORE_LOOP = (BLOCKS_BEFORE_LOOP * BLOCK) / RATE, FADE = 0.15;

/** Weakest level against the full one that a note may have at each of the first times, in dB */
const QUICK = [-40, -22, -13, -7, -4, -2.5, -1, 0];

/** Recorded notes often swell; in music they have to be there in time */
function hasten(measured: Measured): Measured {
  const last = SUSTAINED_TIMES.length - 1;
  const power = SUSTAINED_TIMES.map((_, t) => 10 * Math.log10(measured.levels.reduce((sum, levels) => sum + 10 ** (levels[t] / 10), 1e-9)));
  const raise = power.map((dB, t) => Math.max(0, QUICK[t] - (dB - power[last])));
  const raised = (rows: Float32Array[]) => rows.map(row => row.map((dB, t) => Math.min(dB + raise[t], Math.max(dB, row[last] + 3))));
  return { ...measured, levels: raised(measured.levels), noise: raised(measured.noise) };
}

/** A measured sound that goes on until its key is released: how it starts, and then a loop without a seam */
export function renderSustained(played: Measured, wanted: number, options: SustainedOptions = {}): Wave {
  const { players = 0, apart = 0, vibrato = 0, rate = 5.6, delay = 0.25, shimmer = 0, unsteady = 0.6, noise = 0 } = options, measured = hasten(played);
  const random = createRandom(Math.round(wanted * 16) + measured.levels.length), loop = Math.round(((players ? 3.6 : 3) * RATE) / BLOCK) * BLOCK, seconds = loop / RATE;
  const begin = BLOCKS_BEFORE_LOOP * BLOCK, size = begin + loop, blocks = size / BLOCK;
  const whole = (hz: number): number => Math.max(1, Math.round(hz * seconds)) / seconds, middle = whole(wanted);
  const harmonics: Float32Array[] = [];
  for (let k = 1; k * wanted < TOP_HZ; k++) {
    const levels = levelsOf(measured, k, random);
    if (!levels) break;
    harmonics.push(levels);
  }
  const sides = (players ? [0, 1] : [0]).map(() => new Float32Array(size));

  for (const out of sides) for (let player = 0; player < Math.max(1, players); player++) {
    const hz = players ? whole(wanted * 2 ** ((normal(random) * apart) / 1200)) : middle, late = players ? random() * 0.035 : 0;
    const swing = whole(rate * (players ? 0.9 + random() * 0.2 : 1)), start = random() * TAU;
    const drift = wander(random, seconds, 0.3, 2.5, 4), strength = players ? 0.7 + random() * 0.6 : 1;
    // The pitch follows the sine of the vibrato, so the phase follows its cosine
    const depth = (vibrato * strength * (Math.LN2 / 1200) * hz * TAU) / (TAU * swing), driftDepth = (1.5 * (Math.LN2 / 1200) * hz * TAU) / (TAU * 1.4);
    const phases = new Float64Array(blocks + 1), swings = new Float32Array(blocks + 1);
    for (let b = 0; b <= blocks; b++) {
      const t = (b * BLOCK) / RATE, grown = Math.min(1, Math.max(0, (t - delay) / (BEFORE_LOOP - delay)));
      const eased = grown * grown * (3 - 2 * grown), angle = TAU * swing * (t - BEFORE_LOOP) + start;
      phases[b] = TAU * hz * t - depth * eased * Math.cos(angle) + driftDepth * drift(t - BEFORE_LOOP);
      swings[b] = eased * Math.sin(angle);
    }
    harmonics.forEach((levels, index) => {
      const k = index + 1, resonance = shimmer * normal(random) * Math.min(1, 0.4 + k / 8), own = random() * TAU;
      const slow = wander(random, seconds, 0.4, 5, 4), amount = unsteady * Math.min(2.5, 0.8 + k / 10);
      if (Math.max(...levels) < INAUDIBLE) return;
      let gain = 0, phase = k * phases[0] + own;
      for (let b = 0; b < blocks; b++) {
        const t = ((b + 1) * BLOCK) / RATE, nextPhase = k * phases[b + 1] + own;
        const next = t < late ? 0 : gainOf(levelAt(levels, SUSTAINED_TIMES, t - late, false) + resonance * swings[b + 1] + amount * slow(t - BEFORE_LOOP));
        const step = (nextPhase - phase) / BLOCK, stepRe = Math.cos(step), stepIm = Math.sin(step), change = (next - gain) / BLOCK;
        let re = Math.cos(phase), im = Math.sin(phase);
        for (let i = b * BLOCK, end = i + BLOCK; i < end; i++) {
          out[i] += im * gain;
          gain += change;
          const turned = re * stepRe - im * stepIm;
          im = re * stepIm + im * stepRe; re = turned;
        }
        gain = next; phase = nextPhase;
      }
    });
  }
  for (const out of sides) {
    const breath = new Float32Array(size), fade = Math.round(FADE * RATE);
    addNoiseBands(breath, measured, SUSTAINED_TIMES, random, false, noise + (players ? 10 * Math.log10(players) : 0));
    // The noise at the end of the loop goes over into the noise before its start
    for (let i = 0; i < fade; i++) {
      const part = (i / fade) * (Math.PI / 2), end = size - fade + i;
      breath[end] = breath[end] * Math.cos(part) + breath[begin - fade + i] * Math.sin(part);
    }
    for (let i = 0; i < size; i++) out[i] += breath[i];
  }
  return finish(sides[0], sides[1] ?? null, { hz: middle, loopStart: BEFORE_LOOP, loop: true });
}

function finish(left: Float32Array, right: Float32Array | null, { hz, loop = false, loopStart = 0 }: { hz: number; loop?: boolean; loopStart?: number }): Wave {
  normalize(left, right);
  return { data: left, right: right ?? undefined, hz, loop, loopStart };
}

/** Measurements made up from a spectrum, for sounds of which there are none */
export function describe(harmonics: (k: number) => number, noise: (hz: number) => number, attack: number): Measured {
  const rise = SUSTAINED_TIMES.map(t => 20 * Math.log10(Math.max(1e-4, 1 - Math.exp((-3 * t) / attack))));
  return {
    key: 0, force: 3, stiffness: 0, ratios: null,
    levels: SLOTS.map(k => Float32Array.from(rise, dB => Math.max(SILENCE, 20 * Math.log10(harmonics(k) + 1e-6) + dB))),
    noise: Array.from({ length: BANDS }, (_, i) => Float32Array.from(rise, dB => Math.max(SILENCE, 20 * Math.log10(noise(Math.sqrt(bandLimit(i) * bandLimit(i + 1))) + 1e-6) + dB))),
  };
}
