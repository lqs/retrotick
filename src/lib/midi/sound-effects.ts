// The sound effects of GS, computed: lines that glide, and noise that is filtered and swells
import { compose, type Glide, type Line } from './gliding';
import { noise } from './percussion';
import { addNoise, createRandom, normalize, RATE, type Formant, type NoiseBurst, type Wave } from './waves';

const TAU = 2 * Math.PI;
type Curve = (t: number) => number;

/** Noise whose band and loudness follow curves: Hz of the middle, width as a part of it, and strength, by the time in seconds */
function addWind(data: Float32Array, random: () => number, middle: Curve, width: number, level: Curve): void {
  let s1 = 0, s2 = 0, a1 = 0, g = 0, gain = 0;
  for (let i = 0; i < data.length; i++) {
    if (i % 32 === 0) { g = Math.tan((Math.PI * Math.min(15000, middle(i / RATE))) / RATE); a1 = 1 / (1 + g * (g + width)); gain = level(i / RATE); }
    const v3 = random() * 2 - 1 - s2, v1 = a1 * (s1 + g * v3), v2 = s2 + g * v1;
    s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
    data[i] += v1 * Math.sqrt(width) * gain;
  }
}
const winds = (seconds: number, glides: Glide[], ...bands: [middle: Curve, width: number, level: Curve][]) => (): Wave =>
  compose(seconds, glides, [], (data, random) => { for (const [middle, width, level] of bands) addWind(data, random, middle, width, level); });
/** Sound from one side to the other */
function passing({ data }: Wave, seconds: number): Wave {
  const left = data.slice(), right = data.slice();
  for (let i = 0; i < data.length; i++) { const part = Math.min(1, i / (seconds * RATE)) * 0.5 * Math.PI; left[i] *= 0.25 + 0.75 * Math.cos(part); right[i] *= 0.25 + 0.75 * Math.sin(part); }
  normalize(left, right);
  return { data: left, right, hz: 0, loop: false };
}
const swell = (t: number, from: number, peak: number, to: number): number => (t < from || t > to ? 0 : t < peak ? ((t - from) / (peak - from)) ** 2 : ((to - t) / (to - peak)) ** 1.5);
const fallen = (t: number, seconds: number): number => 10 ** ((-3 * t) / seconds);
/** Something uneven that changes this many times a second, 0 to 1 */
function uneven(seed: number, rate: number): Curve {
  const random = createRandom(seed), points = Array.from({ length: 64 }, random);
  return t => { const at = t * rate, i = Math.floor(at), part = (1 - Math.cos(Math.PI * (at - i))) / 2; return points[i % 64] * (1 - part) + points[(i + 1) % 64] * part; };
}

// --- People and animals ---

/** A throat: a buzz that is 10 dB weaker with each octave, in the resonances of the mouth */
const voice = (hz: Line, level: Line, formants: Formant[], rough = 25, start = 0): Glide => ({ hz, level, harmonics: 10, formants, rough, start });
const HA: Formant[] = [[850, 0.35, 18], [1350, 0.3, 15], [2800, 0.3, 15], [3700, 0.3, 10]], SHOUT: Formant[] = [[1300, 0.4, 14], [2500, 0.4, 18], [3800, 0.35, 12]];

const laughing = (): Wave => compose(1.25, [0, 0.19, 0.37, 0.55, 0.74, 0.94].map((start, i) => voice(
  [[0, 300 - i * 14], [0.04, 345 - i * 17], [0.14, 235 - i * 9]], [[0, -40], [0.03, -3 - i], [0.08, -2 - i], [0.15, -45]], HA, 35, start)),
[0, 0.19, 0.37, 0.55, 0.74, 0.94].map(start => noise(0.5, 900, 4500, 0.09, Math.max(0, start - 0.03), 0.02)));
const screaming = (): Wave => compose(1.1, [voice([[0, 640], [0.12, 1020], [0.5, 1150], [0.85, 1080], [1.1, 620]], [[0, -30], [0.08, -3], [0.4, 0], [0.8, -3], [1.1, -40]], SHOUT, 60)], [noise(0.25, 2000, 8000, 1.5, 0.05, 0.1)]);
const dog = (): Wave => compose(0.3, [voice([[0, 330], [0.05, 540], [0.12, 480], [0.24, 260]], [[0, -35], [0.025, -2], [0.08, 0], [0.16, -10], [0.28, -45]], [[750, 0.5, 14], [1500, 0.4, 12], [2600, 0.4, 6]], 130)], [noise(0.9, 600, 3500, 0.13, 0.01, 0.02)]);
const birds = (): Wave => compose(2.2, [0, 0.16, 0.31, 0.45, 0.9, 1.02, 1.14, 1.26, 1.7, 1.86].map((start, i): Glide => ({
  hz: i < 4 ? [[0, 3100], [0.05, 4300], [0.11, 3300]] : i < 8 ? [[0, 5200], [0.07, 3900]] : [[0, 2900], [0.06, 3600], [0.13, 3500]],
  level: [[0, -40], [0.02, -i * 0.5], [0.07, -4 - i * 0.5], [0.13, -45]], harmonics: [0, -22, -30], rough: 12, start })));
/** Four hooves, again and again */
const horse = (): Wave => compose(2.3, [0, 0.47, 0.94, 1.41, 1.88].flatMap(start => [0, 0.1, 0.19].map((step, i): Glide => ({
  hz: [[0, 420 + i * 70], [0.03, 300 + i * 60]], level: [[0, -3 - (2 - i) * 2], [0.06, -40]], harmonics: [0, -7, -14], start: start + step }))),
[0, 0.47, 0.94, 1.41, 1.88].flatMap(start => [0, 0.1, 0.19].map(step => noise(0.9, 700, 3000, 0.035, start + step))));
const heartBeat = (): Wave => compose(0.55, [[0, 0], [0.22, -4]].map(([start, dB]): Glide => ({ hz: [[0, 72], [0.05, 52], [0.2, 42]], level: [[0, -30], [0.02, dB], [0.07, dB - 6], [0.2, -45]], harmonics: [0, -9, -20], start })));
const footstep = (soft: number) => (): Wave => compose(0.24, [{ hz: [[0, 120], [0.05, 75]], level: [[0, -8], [0.01, -4], [0.08, -40]], harmonics: [0, -10] }],
  [noise(1, 250, 1800 - soft * 600, 0.045), noise(0.5, 1800, 6000 - soft * 1500, 0.03), noise(0.6, 400, 3000, 0.07, 0.09, 0.02)]);
const punch = (): Wave => compose(0.3, [{ hz: [[0, 210], [0.03, 95], [0.2, 60]], level: [[0, -3], [0.01, 0], [0.2, -40]], harmonics: [0, -8, -16] }], [noise(1.6, 900, 4200, 0.05), noise(0.8, 250, 1500, 0.14)]);

// --- Doors, guitars and other things ---

const doorCreaking = (): Wave => compose(1.1, [], [], (data, random) => {
  // Wood that grips and slips, slower and faster, in the resonances of a board
  const speed = uneven(5, 6), strokes: NoiseBurst[] = [];
  for (let t = 0.02; t < 1; t += 1 / (45 + 130 * speed(t) * Math.sin(Math.PI * t))) strokes.push(noise(0.5 + 0.5 * speed(t + 9), 700, 2600, 0.008, t));
  for (const stroke of strokes) addNoise(data, random, stroke);
  addWind(data, random, t => 1100 + 700 * speed(t), 0.08, t => 1.2 * swell(t, 0, 0.5, 1.05) * speed(t + 3));
});
const door = (): Wave => compose(0.6, [{ hz: [[0, 120], [0.05, 82], [0.3, 70]], level: [[0, -4], [0.01, 0], [0.35, -45]], harmonics: [0, -6, -13] }], [noise(1.6, 250, 1800, 0.12), noise(0.8, 2000, 7000, 0.02), noise(0.5, 1200, 5000, 0.03, 0.055), noise(0.3, 150, 900, 0.4, 0.02)]);
const windChime = (): Wave => {
  const random = createRandom(62), bars = Array.from({ length: 26 }, (_, i) => 2100 * 2 ** (i / 12.5));
  return compose(4, bars.reverse().map((hz, i): Glide => ({ hz: [[0, hz]], level: [[0, -40], [0.002, -3 - random() * 6], [2.4, -50]], harmonics: [0], start: i * 0.045 + random() * 0.03 })));
};
const fretNoise = (): Wave => winds(0.22, [], [t => 1900 + 5200 * t, 0.25, t => swell(t, 0, 0.06, 0.2)], [t => 3800 + 7000 * t, 0.2, t => 0.6 * swell(t, 0, 0.09, 0.2)])();
const stroke = (up: boolean) => (): Wave => compose(0.14, [0, 1, 2, 3, 4, 5].map((string): Glide => ({
  hz: [[0, [150, 200, 266, 356, 448, 600][up ? 5 - string : string]]], level: [[0, -5], [0.05, -35]], harmonics: 5, start: string * 0.008 })), Array.from({ length: 6 }, (_, i) => noise(0.7, up ? 1200 : 700, up ? 6000 : 3800, 0.02, i * 0.008)));
const stringSlap = (): Wave => compose(0.22, [{ hz: [[0, 105], [0.1, 98]], level: [[0, 0], [0.2, -40]], harmonics: 5 }], [noise(1.4, 900, 5000, 0.02), noise(0.9, 150, 900, 0.05)]);
const keyClick = (): Wave => compose(0.05, [{ hz: [[0, 900]], level: [[0, -10], [0.03, -45]], harmonics: [0, -4, -6] }], [noise(1, 1800, 6500, 0.016)]);

// --- Traffic ---

/** Explosions in the cylinders, so many a second, through the exhaust */
function addMotor(data: Float32Array, random: () => number, fires: Curve, level: Curve, hz = 110): void {
  for (let t = 0; t < data.length / RATE;) {
    const gain = level(t) * (0.75 + 0.5 * random());
    if (gain > 0.002) {
      const first = Math.floor(t * RATE), pitch = (TAU * hz * (0.9 + random() * 0.2)) / RATE, end = Math.min(data.length, first + 2600);
      for (let i = first; i < end; i++) { const age = i - first, fall = Math.exp(-age / 420); data[i] += gain * fall * (Math.sin(pitch * age) + 0.5 * Math.sin(pitch * 2.7 * age) * fall + (random() - 0.5) * 0.9 * fall); }
    }
    t += 1 / Math.max(4, fires(t));
  }
}
const carEngine = (): Wave => compose(2.2, [], [], (data, random) => {
  addWind(data, random, () => 1100, 0.6, t => (t < 0.7 ? 0.9 * (0.55 + 0.45 * Math.sin(TAU * 7.5 * t)) : 0)); // the starter
  addMotor(data, random, t => (t < 1.2 ? 40 + 130 * (t - 0.65) : 110 - 45 * Math.min(1, t - 1.2)), t => (t < 0.65 ? 0 : 0.9 * Math.min(1, (t - 0.65) * 8)));
});
const carStop = winds(1.1, [{ hz: [[0, 1180], [0.5, 1120], [0.95, 900]], level: [[0, -20], [0.08, -2], [0.7, 0], [1, -40]], harmonics: [0, -5, -9, -14, -20], rough: 110 }], [() => 2300, 0.5, t => 0.9 * swell(t, 0, 0.2, 1.05)]);
const carPass = (): Wave => passing(compose(2, [], [], (data, random) => {
  const near: Curve = t => 1 / (1 + ((t - 0.95) * 3.4) ** 2);
  addMotor(data, random, t => 150 - 38 * Math.tanh((t - 0.95) * 4), t => 0.8 * near(t), 150);
  addWind(data, random, t => 900 - 350 * Math.tanh((t - 0.95) * 3), 1.1, t => 2 * near(t));
}), 2);
const carCrash = (): Wave => compose(1.8, [{ hz: [[0, 95], [0.1, 60]], level: [[0, 2], [0.4, -40]], harmonics: [0, -6, -12] }], [noise(3, 150, 1800, 0.5), noise(2, 1200, 7000, 0.35)], (data, random) => {
  for (let i = 0; i < 60; i++) { // glass and tin
    const start = 0.05 + random() ** 1.7 * 1.1;
    addNoise(data, random, noise(0.9 * (1.3 - start), 1500 + random() * 4000, 6000 + random() * 7000, 0.02 + random() * 0.05, start));
  }
});
const siren = winds(4, [{ hz: Array.from({ length: 9 }, (_, i): [number, number] => [i * 0.5, i % 2 ? 1180 : 640]), level: [[0, -12], [0.1, 0], [3.6, 0], [4, -40]], harmonics: [0, -7, -9, -15, -17, -24], formants: [[1500, 0.6, 6]], rough: 5 }]);
const train = (): Wave => compose(4, [], [], (data, random) => {
  const grown: Curve = t => Math.min(1, 0.35 + t / 3) * Math.min(1, (4 - t) * 2);
  for (let t = 0.05; t < 3.9; t += 0.62) for (const [late, gain] of [[0, 1], [0.13, 0.8]]) {
    addNoise(data, random, noise(2.2 * gain * grown(t), 120, 900, 0.14, t + late));
    addNoise(data, random, noise(1.1 * gain * grown(t), 1200, 5000, 0.05, t + late));
  }
  addWind(data, random, () => 160, 1.2, t => 1.6 * grown(t));
  addWind(data, random, () => 2600, 0.8, t => 0.15 * grown(t));
});
const jet = (): Wave => passing(winds(4.5, [{ hz: [[0, 2900], [1.8, 2700], [2.8, 1500], [4.5, 1150]], level: [[0, -50], [1.8, -14], [2.4, -18], [4, -50]], harmonics: [0, -12], rough: 10 }],
  [t => 1500 - 1100 * Math.min(1, Math.max(0, t - 1.4) / 2), 1.3, t => swell(t, 0, 2, 4.5)], [() => 180, 1.2, t => 1.4 * swell(t, 0.6, 2.5, 4.5)])(), 4);
const helicopter = (): Wave => compose(3.2, [], [], (data, random) => {
  const shape: Curve = t => Math.min(1, t * 3) * Math.min(1, (3.2 - t) * 2);
  for (let t = 0; t < 3.15; t += 0.092) { addNoise(data, random, noise(2.4 * shape(t), 70, 700, 0.07, t, 0.012)); addNoise(data, random, noise(0.5 * shape(t), 900, 4000, 0.03, t, 0.01)); }
  addWind(data, random, () => 420, 1, t => 0.25 * shape(t));
});
const starship = winds(4, [{ hz: [[0, 90], [2, 210], [4, 80]], level: [[0, -30], [1.5, 0], [3, -4], [4, -45]], harmonics: 5, formants: [[700, 0.6, 12]], rough: 20 }, { hz: [[0, 91.5], [2, 206], [4, 82]], level: [[0, -30], [1.5, -2], [3, -6], [4, -45]], harmonics: 5, rough: 20 }],
  [t => 400 + 3200 * Math.sin((Math.PI * t) / 4) ** 2, 0.12, t => 1.5 * swell(t, 0, 2, 4)]);

// --- Weapons ---

const shot = (seconds: number, low: number): { glides: Glide[]; bursts: NoiseBurst[] } => ({
  glides: [{ hz: [[0, low * 2], [0.03, low], [0.3, low * 0.6]], level: [[0, 3], [0.4, -40]], harmonics: [0, -8] }],
  bursts: [noise(3.5, 400, 9000, 0.05), noise(2, 200, 2500, seconds * 0.45), noise(0.7, 90, 800, seconds)],
});
const gunShot = (): Wave => { const { glides, bursts } = shot(1, 110); return compose(1.2, glides, bursts); };
const machineGun = (): Wave => compose(1.3, [], [], (data, random) => {
  for (let i = 0; i < 10; i++) for (const burst of [noise(3, 500, 7000, 0.035, i * 0.095), noise(1.8, 150, 1600, 0.07, i * 0.095)]) addNoise(data, random, burst);
  addNoise(data, random, noise(0.8, 120, 1200, 0.35, 0.87));
});
const laserGun = (): Wave => compose(0.5, [{ hz: [[0, 4200], [0.08, 1500], [0.25, 420], [0.5, 130]], level: [[0, 0], [0.25, -5], [0.5, -40]], harmonics: 7, rough: 15 }], [noise(0.5, 2500, 9000, 0.05)]);
const explosion = (): Wave => compose(3, [{ hz: [[0, 90], [0.1, 48], [1.5, 30]], level: [[0, 4], [0.4, 0], [1.6, -40]], harmonics: [0, -7, -14], rough: 60 }], [noise(4, 300, 6000, 0.12), noise(4, 90, 1100, 1.6)], (data, random) => {
  for (let i = 0; i < 26; i++) addNoise(data, random, noise(0.9 * (1 - i / 30), 200, 2200, 0.08, 0.3 + i * 0.07 + random() * 0.05));
});

// --- Weather and water ---

const gusts = uneven(81, 1.1), drops = (data: Float32Array, random: () => number, count: number, seconds: number, strength: number): void => {
  for (let i = 0; i < count; i++) addNoise(data, random, noise(strength * random() ** 2, 1800 + random() * 3000, 6000 + random() * 8000, 0.004 + random() * 0.006, random() * seconds));
};
const fadedIn = (t: number, seconds: number): number => Math.min(1, t * 4) * Math.min(1, (seconds - t) * 1.5);
const rain = (): Wave => compose(4, [], [], (data, random) => { drops(data, random, 1400, 3.8, 1.4); addWind(data, random, () => 4200, 1.4, t => 0.22 * fadedIn(t, 4)); });
const thunder = (): Wave => compose(4.5, [], [noise(3, 500, 7000, 0.1)], (data, random) => {
  const roll = uneven(80, 7);
  addWind(data, random, t => 90 + 160 * fallen(t, 3), 1.4, t => 5 * Math.min(1, t * 20) * (0.25 + roll(t)) * fallen(t, 6) ** 0.9);
  addWind(data, random, () => 700, 1, t => 0.9 * roll(t + 4) ** 2 * fallen(t, 2.5));
});
const wind = winds(5, [], [t => 380 + 620 * gusts(t), 0.14, t => 2 * (0.3 + gusts(t)) * fadedIn(t, 5)], [t => 800 + 900 * gusts(t + 7), 0.2, t => 0.7 * gusts(t + 2) * fadedIn(t, 5)]);
const seashore = winds(5, [], [t => 500 + 900 * swell(t, 0, 2, 5), 1.3, t => 1.5 * swell(t, 0, 2, 5)], [t => 3000 + 2500 * swell(t, 1, 2.3, 5), 1, t => 0.7 * swell(t, 0.9, 2.3, 5)]);
/** Bubbles ring when they come up, higher the smaller they are, and a little higher at the end */
const bubbles = (seconds: number, count: number, low: number, high: number, water: number) => (): Wave => {
  const random = createRandom(count);
  const rising = Array.from({ length: count }, (_, i): Glide => {
    const hz = low * (high / low) ** random(), long = 0.03 + (0.03 * low) / hz * 3;
    return { hz: [[0, hz], [long, hz * 1.35]], level: [[0, -40], [0.004, -2 - random() * 14], [long, -45]], harmonics: [0], start: ((i + random()) / count) * (seconds - 0.15) };
  });
  return compose(seconds, rising, [], (data, noiseRandom) => addWind(data, noiseRandom, () => 1500, 1.5, t => water * fadedIn(t, seconds)));
};
const stream = bubbles(4, 420, 420, 2600, 0.12), bubble = bubbles(3, 34, 320, 950, 0);

/** By the key of the GS sound effects set, with how loud each one is */
export const EFFECTS: Record<number, [gain: number, wave: () => Wave]> = {
  47: [0.5, fretNoise], 48: [0.6, stroke(true)], 49: [0.6, stroke(false)], 50: [0.8, stringSlap], 51: [0.5, keyClick], 52: [0.8, laughing], 53: [0.7, screaming], 54: [1, punch],
  55: [1.6, heartBeat], 56: [0.7, footstep(0)], 57: [0.7, footstep(1)], 59: [0.6, doorCreaking], 60: [1.2, door], 62: [0.5, windChime], 63: [0.8, carEngine], 64: [0.6, carStop],
  65: [0.9, carPass], 66: [1, carCrash], 67: [0.6, siren], 68: [0.9, train], 69: [0.9, jet], 70: [0.9, helicopter], 71: [0.7, starship], 72: [1.1, gunShot], 73: [1, machineGun],
  74: [0.7, laserGun], 75: [1.4, explosion], 76: [0.8, dog], 77: [0.7, horse], 78: [0.5, birds], 79: [0.5, rain], 80: [1.3, thunder], 81: [0.7, wind], 82: [0.7, seashore], 83: [0.5, stream], 84: [0.6, bubble],
};
