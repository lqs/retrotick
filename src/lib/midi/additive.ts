// Turns models into sound: every partial is an oscillator of its own, and noise in bands makes up the rest.
import { BANDS, SILENCE, STRUCK_TIMES, SUSTAINED_TIMES, type Model } from './models';
import { createRandom, normalize, RATE, type Wave } from './waves';

const TAU = 2 * Math.PI;
/** Samples for which the level and pitch of a partial change evenly */
const BLOCK = 64;
const TOP_HZ = 18000, MOST_HARMONICS = 140;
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

// --- Noise ---

/** Limits of the bands in Hz: 60 to 17000, all equally wide in octaves */
const bandLimit = (i: number, bands = BANDS): number => 60 * (17000 / 60) ** (i / bands);
const NOISE_LENGTH = 1 << 17;
const noises = new Map<string, Float32Array>();

/** A few seconds of noise in one of so many bands, with an RMS of 1. `pitch` moves the bands */
export function noiseOf(band: number, bands = BANDS, pitch = 1): Float32Array {
  const name = `${band} ${bands} ${pitch}`, known = noises.get(name);
  if (known) return known;
  const random = createRandom(band + 77), data = new Float32Array(NOISE_LENGTH), limit = (i: number) => Math.min(RATE * 0.45, bandLimit(i, bands) * pitch), low = limit(band), high = Math.max(low * 1.01, limit(band + 1));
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
  const made = data.map(value => value * scale);
  noises.set(name, made);
  return made;
}

function addNoiseBands(out: Float32Array, { noise }: Model, times: number[], random: () => number, struck: boolean, change = 0): void {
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
  /** How many times as long it rings; the stroke itself stays as it is */
  rings?: number;
  /** Cents between the strings that sound together */
  strings?: number;
  /** How far the partials are spread over both sides, 0 to 1; without it the sound is mono */
  spread?: number;
  /** Louder than the partials, in dB */
  noise?: number;
  /** Clipping by an overdriven amplifier; the loudspeaker then takes the highs away */
  drive?: number;
  /** Cents by which the string is sharp at first, because it swings so wide that its tension rises */
  glide?: number;
}

/** Seconds in which the tension of a string comes back */
const GLIDES = 0.09;
/** Seconds that belong to the stroke */
const STROKE = 0.03;

/** A sound that dies away */
export function renderStruck(model: Model, hz: number, { seconds = 7, rings = 1, strings = 0, spread = 0, noise = 0, drive = 0, glide = 0 }: StruckOptions = {}): Wave {
  const random = createRandom(Math.round(hz * 16) + model.noise.length), partials: { hz: number; levels: Float32Array }[] = [];
  const top = drive ? 5000 : TOP_HZ;
  if (model.ratios) model.ratios.forEach((ratio, i) => { if (ratio * hz < top) partials.push({ hz: ratio * hz, levels: model.levels[i] }); });
  else for (let k = 1; k <= MOST_HARMONICS; k++) {
    const partial = k * hz * Math.sqrt((1 + model.stiffness * k * k) / (1 + model.stiffness)), levels = model.partial(k);
    if (partial > top) break;
    partials.push({ hz: partial, levels });
  }
  const ageAt = (t: number): number => (t < STROKE ? t : STROKE + (t - STROKE) / rings);
  // The sound ends when nothing can be heard any more
  const all = [...partials.map(p => p.levels), ...model.noise];
  let length = 0.06;
  while (length < seconds && all.some(levels => levelAt(levels, STRUCK_TIMES, ageAt(length), true) > INAUDIBLE + 8)) length *= 1.15;
  const size = Math.ceil(Math.min(seconds, length) * RATE), left = new Float32Array(size), right = spread ? new Float32Array(size) : null;

  for (const partial of partials) {
    if (Math.max(...partial.levels) < INAUDIBLE) continue;
    const side = spread * (random() * 2 - 1), copies = strings ? [[-0.5, 0.75], [0.5, 0.35]] : [[0, 1]];
    for (const [detune, share] of copies) {
      const step = (TAU * partial.hz * 2 ** ((detune * strings * (0.6 + random() * 0.8)) / 1200)) / RATE;
      let stepRe = Math.cos(step), stepIm = Math.sin(step);
      const phase = strings ? random() * 0.9 : random() * TAU, toLeft = share * Math.sqrt(1 - side), toRight = share * Math.sqrt(1 + side);
      let re = Math.cos(phase), im = Math.sin(phase), gain = 0;
      for (let start = 0; start < size; start += BLOCK) {
        if (glide && start / RATE < GLIDES * 6) {
          const turn = step * 2 ** ((glide * Math.exp(-start / RATE / GLIDES)) / 1200);
          stepRe = Math.cos(turn); stepIm = Math.sin(turn);
        }
        const dB = levelAt(partial.levels, STRUCK_TIMES, ageAt((start + BLOCK) / RATE), true);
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
  addNoiseBands(left, model, STRUCK_TIMES, random, true, noise);
  if (right) addNoiseBands(right, model, STRUCK_TIMES, random, true, noise);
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
  /** Cents by which a player starts too low, and finds the pitch at once */
  scoop?: number;
  /** Louder than in the model, in dB */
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

const SCOOPS = 0.035;
/** Blocks before the loop, which starts and ends between two blocks */
const BLOCKS_BEFORE_LOOP = 552, BEFORE_LOOP = (BLOCKS_BEFORE_LOOP * BLOCK) / RATE, FADE = 0.15;
const BLOCKS_OF_ATTACK = BLOCKS_BEFORE_LOOP, BLOCKS_A_STEP = 4;

/** Weakest level against the full one that a note may have at each of the first times, in dB */
const QUICK = [-36, -17, -9, -4.5, -2, -1, 0, 0];

/** Long single notes often swell; in music they have to be there in time */
function hasten(model: Model): Model {
  const last = SUSTAINED_TIMES.length - 1, low = Array.from({ length: 24 }, (_, i) => model.partial(i + 1));
  const power = SUSTAINED_TIMES.map((_, t) => 10 * Math.log10(low.reduce((sum, levels) => sum + 10 ** (levels[t] / 10), 1e-9)));
  const raise = power.map((dB, t) => Math.max(0, QUICK[t] - (dB - power[last])));
  const raised = (row: Float32Array) => row.map((dB, t) => Math.min(dB + raise[t], Math.max(dB, row[last] + 3)));
  return { ...model, partial: k => raised(model.partial(k)), noise: model.noise.map(raised) };
}

/** A harmonic: its number, its own phase, and its strength at the edge of each block */
interface Oscillator { k: number; own: number; gains: Float64Array }
/** So many oscillators are computed in one go, because a processor can turn them at the same time */
const TOGETHER = 4;

/** `phases`: that of the fundamental at the edge of each block */
function addOscillators(out: Float32Array, [a, b, c, d]: Oscillator[], phases: Float64Array, blocks: number): void {
  for (let block = 0; block < blocks; block++) {
    const from = phases[block], turn = (phases[block + 1] - from) / BLOCK;
    const aRe = Math.cos(a.k * turn), aIm = Math.sin(a.k * turn), bRe = Math.cos(b.k * turn), bIm = Math.sin(b.k * turn);
    const cRe = Math.cos(c.k * turn), cIm = Math.sin(c.k * turn), dRe = Math.cos(d.k * turn), dIm = Math.sin(d.k * turn);
    let ax = Math.cos(a.k * from + a.own), ay = Math.sin(a.k * from + a.own), bx = Math.cos(b.k * from + b.own), by = Math.sin(b.k * from + b.own);
    let cx = Math.cos(c.k * from + c.own), cy = Math.sin(c.k * from + c.own), dx = Math.cos(d.k * from + d.own), dy = Math.sin(d.k * from + d.own);
    let ag = a.gains[block], bg = b.gains[block], cg = c.gains[block], dg = d.gains[block];
    const aStep = (a.gains[block + 1] - ag) / BLOCK, bStep = (b.gains[block + 1] - bg) / BLOCK, cStep = (c.gains[block + 1] - cg) / BLOCK, dStep = (d.gains[block + 1] - dg) / BLOCK;
    for (let i = block * BLOCK, end = i + BLOCK; i < end; i++) {
      out[i] += ay * ag + by * bg + cy * cg + dy * dg;
      ag += aStep; bg += bStep; cg += cStep; dg += dStep;
      const at = ax * aRe - ay * aIm, bt = bx * bRe - by * bIm, ct = cx * cRe - cy * cIm, dt = dx * dRe - dy * dIm;
      ay = ax * aIm + ay * aRe; by = bx * bIm + by * bRe; cy = cx * cIm + cy * cRe; dy = dx * dIm + dy * dRe;
      ax = at; bx = bt; cx = ct; dx = dt;
    }
  }
}

/** A sound that goes on until its key is released: how it starts, and then a loop without a seam */
export function renderSustained(played: Model, wanted: number, options: SustainedOptions = {}): Wave {
  const { players = 0, apart = 0, vibrato = 0, rate = 5.6, delay = 0.25, shimmer = 0, unsteady = 0.6, noise = 0, scoop = 0 } = options, model = hasten(played);
  const random = createRandom(Math.round(wanted * 16) + players), loop = Math.round(((players ? 3.6 : 3) * RATE) / BLOCK) * BLOCK, seconds = loop / RATE;
  const begin = BLOCKS_BEFORE_LOOP * BLOCK, size = begin + loop, blocks = size / BLOCK;
  const whole = (hz: number): number => Math.max(1, Math.round(hz * seconds)) / seconds, middle = whole(wanted);
  const harmonics: Float32Array[] = [];
  for (let k = 1; k * wanted < TOP_HZ; k++) {
    harmonics.push(model.partial(k));
  }
  const sides = (players ? [0, 1] : [0]).map(() => new Float32Array(size));

  for (const out of sides) for (let player = 0; player < Math.max(1, players); player++) {
    const hz = players ? whole(wanted * 2 ** ((normal(random) * apart) / 1200)) : middle, late = players ? random() * 0.035 : 0;
    const swing = whole(rate * (players ? 0.9 + random() * 0.2 : 1)), start = random() * TAU;
    const drift = wander(random, seconds, 0.3, 2.5, 4), strength = players ? 0.7 + random() * 0.6 : 1;
    // The pitch follows the sine of the vibrato, so the phase follows its cosine
    const depth = (vibrato * strength * (Math.LN2 / 1200) * hz * TAU) / (TAU * swing), driftDepth = (1.5 * (Math.LN2 / 1200) * hz * TAU) / (TAU * 1.4);
    const scooped = TAU * hz * ((scoop * strength * Math.LN2) / 1200) * SCOOPS;
    const phases = new Float64Array(blocks + 1), swings = new Float32Array(blocks + 1);
    for (let b = 0; b <= blocks; b++) {
      const t = (b * BLOCK) / RATE, grown = Math.min(1, Math.max(0, (t - delay) / (BEFORE_LOOP - delay)));
      const eased = grown * grown * (3 - 2 * grown), angle = TAU * swing * (t - BEFORE_LOOP) + start;
      phases[b] = TAU * hz * t - depth * eased * Math.cos(angle) - scooped * (1 - Math.exp(-t / SCOOPS)) + driftDepth * drift(t - BEFORE_LOOP);
      swings[b] = eased * Math.sin(angle);
    }
    const voices: Oscillator[] = [];
    harmonics.forEach((levels, index) => {
      const k = index + 1, resonance = shimmer * normal(random) * Math.min(1, 0.4 + k / 8), own = random() * TAU;
      const slow = wander(random, seconds, 0.4, 5, 4), amount = unsteady * Math.min(2.5, 0.8 + k / 10);
      if (Math.max(...levels) < INAUDIBLE) return;
      const gains = new Float64Array(blocks + 1);
      // At first every block has a level of its own; later they change slowly
      for (let b = 1, before = 0; before < blocks; b = Math.min(blocks, b + (b < BLOCKS_OF_ATTACK ? 1 : BLOCKS_A_STEP))) {
        const t = (b * BLOCK) / RATE;
        if (t >= late) gains[b] = gainOf(levelAt(levels, SUSTAINED_TIMES, t - late, false) + resonance * swings[b] + amount * slow(t - BEFORE_LOOP));
        for (let i = before + 1; i < b; i++) gains[i] = gains[before] + ((gains[b] - gains[before]) * (i - before)) / (b - before);
        before = b;
      }
      voices.push({ k, own, gains });
    });
    while (voices.length % TOGETHER) voices.push({ k: 0, own: 0, gains: new Float64Array(blocks + 1) });
    for (let i = 0; i < voices.length; i += TOGETHER) addOscillators(out, voices.slice(i, i + TOGETHER), phases, blocks);
  }
  for (const out of sides) {
    const breath = new Float32Array(size), fade = Math.round(FADE * RATE);
    addNoiseBands(breath, model, SUSTAINED_TIMES, random, false, noise + (players ? 10 * Math.log10(players) : 0));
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

/** A model made up from a spectrum */
export function describe(harmonics: (k: number) => number, noise: (hz: number) => number, attack: number): Model {
  const rise = SUSTAINED_TIMES.map(t => 20 * Math.log10(Math.max(1e-4, 1 - Math.exp((-3 * t) / attack))));
  // The strongest harmonic is at 0 dB
  const most = 20 * Math.log10(Math.max(...Array.from({ length: 24 }, (_, i) => harmonics(i + 1))));
  const over = (strength: number): Float32Array => Float32Array.from(rise, dB => Math.max(SILENCE, 20 * Math.log10(strength + 1e-6) - most + dB));
  return {
    key: 0, force: 1, stiffness: 0, ratios: null, levels: [], partial: k => over(harmonics(k)),
    noise: Array.from({ length: BANDS }, (_, i) => over(noise(Math.sqrt(bandLimit(i) * bandLimit(i + 1))))),
  };
}
