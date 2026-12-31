import { renderStruck } from './additive';
import type { Measurements } from './measured';
import { addNoise, createRandom, normalize, RATE, type NoiseBurst, type Wave } from './waves';

export interface Drum {
  wave: (force: number, measurements: Measurements) => Wave | null;
  /** It comes from measurements, and sounds different when it is struck harder */
  real?: boolean;
  gain: number;
  /** -1 (left) to 1 */
  pan: number;
  /** A drum silences the others of its group, as a closed hi-hat does with the open one */
  group?: number;
}

/** A skin or shell whose pitch falls: from and to in Hz, seconds of the fall, strength, seconds until it has died away */
type Skin = [from: number, to: number, fall: number, strength: number, seconds: number];

function build(seconds: number, skins: Skin[], bursts: NoiseBurst[], drive = 0): Wave {
  const data = new Float32Array(Math.ceil(seconds * RATE)), random = createRandom(data.length + skins.length);
  for (const [from, to, fall, strength, time] of skins) {
    const decay = 10 ** (-3 / (time * RATE)), bend = Math.exp(-1 / (fall * RATE + 1));
    let phase = 0, level = strength, above = from - to;
    for (let i = 0; i < data.length; i++) {
      phase += (2 * Math.PI * (to + above)) / RATE;
      data[i] += Math.sin(phase) * level;
      above *= bend; level *= decay;
    }
  }
  for (const burst of bursts) addNoise(data, random, burst);
  if (drive) for (let i = 0; i < data.length; i++) data[i] = Math.tanh(data[i] * drive);
  const fade = Math.min(data.length, 320);
  for (let i = 0; i < fade; i++) data[data.length - 1 - i] *= i / fade;
  return { data: normalize(data), hz: 0, loop: false };
}

/** Cymbals are many square waves that do not fit together, with the lows taken away */
function cymbal(seconds: number, base: number, from: number, ping = 0): Wave {
  const data = new Float32Array(Math.ceil(seconds * RATE)), random = createRandom(Math.round(base));
  const ratios = [1, 1.342, 1.483, 1.931, 2.546, 2.63, 3.17, 3.71], phases = ratios.map(random);
  const highPass = 1 - Math.exp((-2 * Math.PI * from) / RATE), decay = 10 ** (-3 / (seconds * RATE));
  let low1 = 0, low2 = 0, level = 1;
  for (let i = 0; i < data.length; i++) {
    let metal = (random() * 2 - 1) * 2.5;
    for (let r = 0; r < ratios.length; r++) { phases[r] += (base * ratios[r]) / RATE; metal += phases[r] % 1 < 0.5 ? 0.35 : -0.35; }
    low1 += highPass * (metal - low1);
    low2 += highPass * (metal - low1 - low2);
    // The stroke is louder than what rings on
    data[i] = (metal - low1 - low2) * level * (0.35 + 0.65 * Math.exp((-i * 14) / (seconds * RATE)));
    level *= decay;
  }
  if (ping) for (const [ratio, strength] of [[5.1, 1], [7.7, 0.6], [11.3, 0.4]]) {
    for (let i = 0; i < data.length; i++) data[i] += ping * strength * Math.sin((2 * Math.PI * base * ratio * i) / RATE) * Math.exp((-i * 9) / (seconds * RATE));
  }
  return { data: normalize(data), hz: 0, loop: false };
}

const noise = (strength: number, from: number, to: number, seconds: number, start = 0, attack = 0): NoiseBurst => ({ strength, from, to, seconds, start, attack });
const drum = (gain: number, pan: number, wave: () => Wave, group?: number): Drum => ({ wave, gain, pan, group });
/** A measured drum. `pitch` moves it, to a larger or smaller one; `spread` is how wide it sounds, 0 to 1 */
const real = (gain: number, pan: number, name: number, { pitch = 1, spread = 0, seconds = 2.5 } = {}, group?: number): Drum => ({
  gain, pan, group, real: true,
  wave: (force, measurements) => {
    const measured = measurements.drum(String(name), force);
    return measured && { ...renderStruck(measured, pitch, { seconds, spread }), hz: 0 };
  },
});
const kick = (from: number, to: number, seconds: number, click: number) => () => build(seconds, [[from, to, 0.02, 1, seconds]], [noise(click * 3, 1500, 6000, 0.02), noise(click * 2, 150, 900, 0.05)], 1.5);
const snare = (hz: number, rattle: number, seconds: number) => () => build(seconds, [[hz * 1.5, hz, 0.01, 0.8, 0.16], [hz * 2.4, hz * 1.75, 0.01, 0.45, 0.1]], [noise(rattle, 900, 9000, seconds), noise(rattle, 3000, 12000, 0.04)], 1.2);
const tom = (hz: number, seconds = 0.6) => () => build(seconds, [[hz * 1.6, hz, 0.05, 1, seconds], [hz * 2.4, hz * 1.6, 0.03, 0.35, seconds * 0.5]], [noise(2, 250, 3500, 0.06)], 1.2);
const metal = (partials: [number, number][], seconds: number) => () => build(seconds, partials.map(([hz, strength]): Skin => [hz, hz, 0.01, strength, seconds]), [noise(0.3, 3000, 9000, 0.008)]);
const shake = (seconds: number, attack: number, from = 4000) => () => build(seconds + attack, [], [noise(1, from, 13000, seconds, 0, attack)]);
const hat = (seconds: number) => () => cymbal(seconds, 420, 7000);
const scrape = (strokes: number, seconds: number) => () =>
  build(seconds, [], Array.from({ length: strokes }, (_, i) => noise(0.4 + (0.6 * i) / strokes, 1800, 7000, 0.012, (i * (seconds - 0.03)) / strokes)));

const HATS = 1, WHISTLES = 2, GUIROS = 3, CUICAS = 4, TRIANGLES = 5;

/** The standard drum set of General MIDI and GS, by key */
export const STANDARD_SET: Record<number, Drum> = {
  27: drum(1.25, 0, () => build(0.12, [[3000, 200, 0.02, 1, 0.12]], [])), 28: drum(0.95, 0, () => build(0.15, [], [noise(1, 1000, 9000, 0.1)])),
  29: drum(0.79, 0, scrape(4, 0.12)), 30: drum(0.79, 0, scrape(5, 0.16)), 31: drum(0.87, 0, metal([[1800, 1], [2700, 0.5]], 0.05)),
  32: drum(0.26, 0, metal([[2500, 1]], 0.03)), 33: drum(0.38, 0, metal([[1000, 1], [2100, 0.4]], 0.04)),
  34: drum(0.6, 0, metal([[2600, 1], [3900, 0.6], [5300, 0.4]], 0.7)), 35: real(1.61, 0, 36, { pitch: 0.88 }), 36: real(1.74, 0, 36), 37: real(0.52, 0.05, 37),
  38: real(1.08, 0.05, 38, { spread: 0.3 }),
  39: drum(0.83, 0.1, () => build(0.3, [], [0, 0.011, 0.023].map(start => noise(1, 700, 3500, 0.02, start)).concat(noise(1, 700, 3500, 0.2, 0.034)))),
  40: real(0.99, 0.05, 40, { spread: 0.3 }), 41: real(1.52, -0.45, 41, { pitch: 0.92 }), 42: real(0.31, 0.35, 42, { spread: 0.3 }, HATS),
  43: real(1.5, -0.3, 41, { pitch: 1.05 }), 44: real(0.24, 0.35, 44, { spread: 0.3 }, HATS), 45: real(1.4, -0.12, 41, { pitch: 1.22 }),
  46: real(0.72, 0.35, 46, { spread: 0.4, seconds: 3 }, HATS), 47: real(1.4, 0.1, 48, { pitch: 0.88 }), 48: real(1.4, 0.28, 48),
  49: real(0.9, -0.3, 49, { spread: 0.8, seconds: 6 }), 50: real(1.16, 0.45, 48, { pitch: 1.18 }), 51: real(0.32, -0.4, 51, { spread: 0.5, seconds: 5 }),
  52: real(0.8, -0.4, 52, { spread: 0.8, seconds: 5 }), 53: real(0.5, -0.4, 53, { spread: 0.5, seconds: 5 }), 54: real(0.6, 0.1, 54),
  55: real(0.5, 0.1, 55, { spread: 0.8, seconds: 3 }), 56: real(1.11, 0.2, 56), 57: real(0.91, 0.35, 57, { spread: 0.8, seconds: 6, pitch: 1.07 }),
  58: drum(0.7, -0.5, scrape(18, 0.55)), 59: real(0.32, -0.3, 59, { spread: 0.5, seconds: 5 }), 60: real(1.08, 0.45, 60), 61: real(1.3, 0.45, 61), 62: real(0.52, -0.3, 62),
  63: real(1.71, -0.3, 63), 64: real(2.09, -0.3, 64), 65: real(1.3, 0.3, 65, { spread: 0.2 }), 66: real(1.6, 0.3, 66, { spread: 0.2 }), 67: real(0.6, -0.4, 67),
  68: real(0.6, -0.4, 67, { pitch: 0.74 }), 69: real(0.5, -0.4, 69), 70: real(0.29, -0.4, 70), 71: real(0.79, 0.4, 71, { seconds: 0.2 }, WHISTLES),
  72: real(1.04, 0.4, 71, undefined, WHISTLES), 73: drum(0.5, 0.45, scrape(8, 0.1), GUIROS), 74: drum(0.6, 0.45, scrape(26, 0.45), GUIROS),
  75: drum(0.96, 0.4, metal([[2500, 1], [2560, 0.4]], 0.08)), 76: real(0.58, 0.4, 76), 77: real(0.63, 0.4, 76, { pitch: 0.78 }),
  78: real(1.6, -0.3, 78, undefined, CUICAS), 79: drum(1.01, -0.3, () => build(0.28, [[620, 420, 0.08, 1, 0.5], [1240, 840, 0.08, 0.3, 0.4]], []), CUICAS),
  80: real(0.33, -0.45, 80, undefined, TRIANGLES), 81: real(0.48, -0.45, 81, { spread: 0.3, seconds: 5 }, TRIANGLES), 82: drum(0.72, 0.2, shake(0.07, 0.03, 5000)),
  83: real(0.84, 0.2, 83, { spread: 0.5 }), 84: real(0.48, 0.2, 84, { spread: 0.8, seconds: 5 }), 85: drum(0.31, 0.3, metal([[1500, 1], [2350, 0.6]], 0.05)),
  86: drum(1.2, 0.3, tom(105, 0.12)), 87: drum(2.09, 0.3, tom(98, 0.9)),
};

/** What the electronic sets have in place of the standard drums */
const ELECTRONIC: Record<number, Drum> = {
  35: drum(1.9, 0, kick(110, 46, 0.7, 0.15)), 36: drum(1.9, 0, kick(140, 50, 0.8, 0.15)), 38: drum(1.2, 0, snare(180, 0.9, 0.16)), 40: drum(1.2, 0, snare(200, 1.6, 0.26)),
  42: drum(0.5, 0.35, hat(0.05), HATS), 46: drum(0.5, 0.35, hat(0.4), HATS), 56: drum(0.7, 0.2, metal([[540, 1], [800, 1]], 0.35)),
  ...Object.fromEntries([41, 43, 45, 47, 48, 50].map((key, i) => [key, drum(1.4, -0.45 + i * 0.18, () => build(0.6, [[130 + i * 32, 75 + i * 22, 0.09, 1, 0.6]], []))])),
};

/** Programs of the drum channel whose drums are electronic: electronic, TR-808 */
const ELECTRONIC_SETS = [24, 25];

export const findDrum = (program: number, key: number): Drum | undefined =>
  (ELECTRONIC_SETS.includes(program) ? ELECTRONIC[key] : undefined) ?? STANDARD_SET[key];
