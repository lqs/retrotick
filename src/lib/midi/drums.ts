import { addNoise, createRandom, normalize, RATE, type NoiseBurst, type Wave } from './waves';

export interface Drum {
  wave: () => Wave;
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
const kick = (from: number, to: number, seconds: number, click: number) => () => build(seconds, [[from, to, 0.02, 1, seconds]], [noise(click * 3, 1500, 6000, 0.02), noise(click * 2, 150, 900, 0.05)], 1.5);
const snare = (hz: number, rattle: number, seconds: number) => () => build(seconds, [[hz * 1.5, hz, 0.01, 0.8, 0.16], [hz * 2.4, hz * 1.75, 0.01, 0.45, 0.1]], [noise(rattle, 900, 9000, seconds), noise(rattle, 3000, 12000, 0.04)], 1.2);
const tom = (hz: number, seconds = 0.6) => () => build(seconds, [[hz * 1.6, hz, 0.05, 1, seconds], [hz * 2.4, hz * 1.6, 0.03, 0.35, seconds * 0.5]], [noise(2, 250, 3500, 0.06)], 1.2);
const hand = (hz: number, seconds: number, slap: number) => () => build(seconds, [[hz * 1.15, hz, 0.01, 1, seconds], [hz * 1.9, hz * 1.85, 0.01, 0.4, seconds * 0.5]], [noise(slap, 700, 5000, 0.02)]);
const metal = (partials: [number, number][], seconds: number) => () => build(seconds, partials.map(([hz, strength]): Skin => [hz, hz, 0.01, strength, seconds]), [noise(0.3, 3000, 9000, 0.008)]);
const shake = (seconds: number, attack: number, from = 4000) => () => build(seconds + attack, [], [noise(1, from, 13000, seconds, 0, attack)]);
const hat = (seconds: number) => () => cymbal(seconds, 420, 7000);
const scrape = (strokes: number, seconds: number) => () =>
  build(seconds, [], Array.from({ length: strokes }, (_, i) => noise(0.4 + (0.6 * i) / strokes, 1800, 7000, 0.012, (i * (seconds - 0.03)) / strokes)));
const whistle = (seconds: number) => () => build(seconds, [[2350, 2300, 0.02, 1, seconds * 6], [2480, 2440, 0.02, 0.8, seconds * 6]], [noise(0.2, 2000, 6000, seconds)]);

const HATS = 1, WHISTLES = 2, GUIROS = 3, CUICAS = 4, TRIANGLES = 5;
const TRIANGLE: [number, number][] = [[4100, 1], [5650, 0.6], [6900, 0.8], [9200, 0.4]];

/** The standard drum set of General MIDI and GS, by key */
export const STANDARD_SET: Record<number, Drum> = {
  27: drum(0.6, 0, () => build(0.12, [[3000, 200, 0.02, 1, 0.12]], [])), 28: drum(0.6, 0, () => build(0.15, [], [noise(1, 1000, 9000, 0.1)])),
  29: drum(0.5, 0, scrape(4, 0.12)), 30: drum(0.5, 0, scrape(5, 0.16)), 31: drum(0.6, 0, metal([[1800, 1], [2700, 0.5]], 0.05)),
  32: drum(0.5, 0, metal([[2500, 1]], 0.03)), 33: drum(0.6, 0, metal([[1000, 1], [2100, 0.4]], 0.04)), 34: drum(0.6, 0, metal([[2600, 1], [3900, 0.6], [5300, 0.4]], 0.7)),
  35: drum(2.8, 0, kick(130, 48, 0.4, 0.4)), 36: drum(2.3, 0, kick(170, 56, 0.32, 0.8)),
  37: drum(0.9, 0.05, () => build(0.09, [[1700, 1650, 0.01, 1, 0.05], [480, 470, 0.01, 0.6, 0.05]], [noise(0.8, 1500, 8000, 0.02)])),
  38: drum(1.3, 0.05, snare(185, 1.1, 0.24)), 39: drum(1, 0.1, () => build(0.3, [], [0, 0.011, 0.023].map(start => noise(1, 700, 3500, 0.02, start)).concat(noise(1, 700, 3500, 0.2, 0.034)))),
  40: drum(1.3, 0.05, snare(215, 1.4, 0.2)),
  41: drum(2, -0.45, tom(75, 0.75)), 42: drum(0.6, 0.35, hat(0.09), HATS), 43: drum(1.8, -0.3, tom(92, 0.7)), 44: drum(0.5, 0.35, hat(0.07), HATS),
  45: drum(1.4, -0.12, tom(115, 0.65)), 46: drum(0.6, 0.35, hat(0.6), HATS), 47: drum(1.4, 0.1, tom(140, 0.6)), 48: drum(1.4, 0.28, tom(170, 0.55)),
  49: drum(1.3, -0.3, () => cymbal(2.2, 310, 2800)), 50: drum(1.4, 0.45, tom(205, 0.5)), 51: drum(0.22, -0.4, () => cymbal(1.8, 480, 5000, 0.7)),
  52: drum(0.8, -0.4, () => cymbal(1.8, 250, 1800)), 53: drum(0.6, -0.4, () => cymbal(1.6, 560, 5500, 2)), 54: drum(0.6, 0.1, shake(0.22, 0.004, 6000)),
  55: drum(0.8, 0.1, () => cymbal(1.1, 380, 3500)), 56: drum(0.7, 0.2, metal([[562, 1], [845, 0.9], [1690, 0.3]], 0.3)), 57: drum(1.2, 0.35, () => cymbal(2, 340, 3000)),
  58: drum(0.7, -0.5, scrape(18, 0.55)), 59: drum(0.22, -0.3, () => cymbal(1.8, 520, 5400, 0.5)),
  60: drum(0.9, 0.45, hand(420, 0.2, 0.5)), 61: drum(0.9, 0.45, hand(300, 0.3, 0.4)), 62: drum(0.9, -0.3, hand(360, 0.09, 0.8)), 63: drum(0.9, -0.3, hand(345, 0.35, 0.4)), 64: drum(1, -0.3, hand(230, 0.4, 0.3)),
  65: drum(0.9, 0.3, hand(480, 0.35, 0.9)), 66: drum(1.6, 0.3, hand(330, 0.4, 0.9)), 67: drum(0.6, -0.4, metal([[1130, 1], [1720, 0.5], [3010, 0.3]], 0.35)), 68: drum(0.6, -0.4, metal([[790, 1], [1220, 0.5], [2130, 0.3]], 0.4)),
  69: drum(0.5, -0.4, shake(0.06, 0.035)), 70: drum(0.5, -0.4, shake(0.05, 0.006)), 71: drum(0.5, 0.4, whistle(0.14), WHISTLES), 72: drum(0.5, 0.4, whistle(0.45), WHISTLES),
  73: drum(0.6, 0.45, scrape(8, 0.1), GUIROS), 74: drum(0.6, 0.45, scrape(26, 0.45), GUIROS), 75: drum(0.8, 0.4, metal([[2500, 1], [2560, 0.4]], 0.08)),
  76: drum(0.4, 0.4, metal([[1050, 1], [2700, 0.4]], 0.07)), 77: drum(0.4, 0.4, metal([[790, 1], [2050, 0.4]], 0.08)),
  78: drum(0.7, -0.3, () => build(0.16, [[520, 760, 0.05, 1, 0.4], [1040, 1520, 0.05, 0.3, 0.3]], []), CUICAS), 79: drum(0.7, -0.3, () => build(0.28, [[620, 420, 0.08, 1, 0.5], [1240, 840, 0.08, 0.3, 0.4]], []), CUICAS),
  80: drum(0.12, -0.45, metal(TRIANGLE, 0.09), TRIANGLES), 81: drum(0.4, -0.45, metal(TRIANGLE, 1.6), TRIANGLES), 82: drum(0.5, 0.2, shake(0.07, 0.03, 5000)),
  83: drum(0.4, 0.2, () => build(1, [], Array.from({ length: 9 }, (_, i) => noise(1, 6000, 13000, 0.12, i * 0.09)))),
  84: drum(0.4, 0.2, () => build(2.2, Array.from({ length: 14 }, (_, i): Skin => [2600 + i * 330, 2600 + i * 330, 0.01, 0.4, 2]), [])),
  85: drum(0.7, 0.3, metal([[1500, 1], [2350, 0.6]], 0.05)), 86: drum(1.2, 0.3, tom(105, 0.12)), 87: drum(1.2, 0.3, tom(98, 0.9)),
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
