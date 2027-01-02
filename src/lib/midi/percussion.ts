// Percussion that is computed from a few lines and bursts of noise
import { compose, type Glide } from './gliding';
import { addNoise, RATE, type NoiseBurst, type Wave } from './waves';

export const noise = (strength: number, from: number, to: number, seconds: number, start = 0, attack = 0): NoiseBurst => ({ strength, from, to, seconds, start, attack });

// --- Cuicas: a drum with a stick on the inside of its skin. A wet cloth grips the stick and slips again, hundreds of times a second ---

/** The hand on the skin makes it short and high; the first overtone is as strong as the note */
export const cuicaMute = (): Wave => compose(0.17, [
  { hz: [[0, 635], [0.02, 650], [0.05, 704], [0.1, 703], [0.14, 655]], level: [[0, -40], [0.01, -24], [0.02, -14], [0.035, -7], [0.065, 0], [0.1, -4], [0.125, -11], [0.145, -26], [0.165, -50]], harmonics: [0, 0, -21, -23, -36, -35, -39, -45], rough: 7 },
], [noise(0.05, 700, 3000, 0.1, 0.01, 0.03)]);
/** The open skin, on a long stroke */
export const cuicaOpen = (): Wave => compose(0.2, [
  { hz: [[0, 261], [0.05, 264], [0.12, 269], [0.18, 260]], level: [[0, -40], [0.01, -14], [0.03, -4], [0.085, 0], [0.11, -4], [0.14, -14], [0.165, -28], [0.2, -50]], harmonics: [0, -2, -18, -24, -17, -36, -35, -46], rough: 9 },
], [noise(0.05, 300, 2200, 0.12, 0.005, 0.03)]);

// --- Small sounds ---

/** Two shells of hard wood that close one after the other */
export const castanets = (): Wave => compose(0.11, [], [0, 0.021].flatMap((start, i) => [
  noise(1 - i * 0.25, 1000, 2100, 0.02, start), noise(0.8 - i * 0.2, 2400, 4200, 0.012, start), noise(0.35, 5000, 12000, 0.005, start),
]));
/** A resonant filter that snaps shut */
export const filterSnap = (): Wave => compose(0.09, [{ hz: [[0, 5200], [0.008, 1400], [0.025, 420], [0.08, 230]], level: [[0, -4], [0.02, 0], [0.05, -12], [0.09, -45]], harmonics: 14 }]);
export const slap = (): Wave => compose(0.3, [], [noise(1, 250, 9000, 0.26), noise(0.8, 2500, 14000, 0.05)]);
/** A record that is pushed or pulled under the needle */
export const scratch = (back: boolean): Wave => compose(back ? 0.16 : 0.13, [{
  hz: back ? [[0, 1250], [0.05, 950], [0.16, 420]] : [[0, 480], [0.06, 900], [0.13, 1300]],
  level: back ? [[0, -12], [0.02, 0], [0.09, -3], [0.16, -35]] : [[0, -14], [0.03, -3], [0.09, 0], [0.13, -30]], harmonics: 9, rough: 160,
}], [noise(1.2, 700, 2600, 0.14, 0, 0.02)]);
/** Several hands, and the room that answers */
export const claps = (): Wave => compose(0.28, [], [0, 0.011, 0.022].map(start => noise(1, 750, 2300, 0.016, start)).concat(noise(0.85, 750, 2300, 0.2, 0.033), noise(0.25, 2500, 9000, 0.1, 0.033)));
/** The bell of a metronome */
export const smallBell = (): Wave => compose(1.3, [[5555, 0, 1.3], [5575, -5, 1.1], [2770, -18, 0.6], [8900, -14, 0.5], [11900, -20, 0.3]].map(([hz, dB, time]): Glide =>
  ({ hz: [[0, hz]], level: [[0, dB - 30], [0.001, dB], [time, dB - 60]], harmonics: [0] })), [noise(0.15, 2000, 9000, 0.006)]);

// --- Electronic drums ---

/** A sine that an envelope shuts off, and its pitch falls as it does */
const boom = (from: number, to: number, fall: number, seconds: number, second = -40): Glide => ({ hz: [[0, from], [fall * 0.3, to + (from - to) * 0.45], [fall, to]], level: [[0, -12], [0.002, 0], [seconds, -60]], harmonics: [0, second] });

export const electronicKick = (): Wave => compose(0.34, [boom(150, 50, 0.07, 0.34, -16)], [noise(1.2, 1200, 6000, 0.012), noise(0.7, 150, 900, 0.04)]);
export const electronicSnare = (): Wave => compose(0.36, [{ hz: [[0, 228], [0.05, 200], [0.1, 155], [0.2, 128]], level: [[0, -6], [0.003, 0], [0.36, -45]], harmonics: [0, -20, -30] }], [noise(0.9, 1500, 13000, 0.24), noise(0.5, 300, 2500, 0.07)]);
/** The hexagonal pads: the pitch falls for as long as it sounds */
export const electronicTom = (hz: number) => (): Wave => compose(0.55, [{ hz: [[0, hz * 1.28], [0.08, hz * 1.14], [0.2, hz * 0.85], [0.55, hz * 0.62]], level: [[0, -8], [0.003, 0], [0.16, -2], [0.3, -18], [0.55, -50]], harmonics: [0, -34, -36] }], [noise(0.5, 700, 9000, 0.03)]);

export const rhythmKick = (): Wave => compose(1, [{ hz: [[0, 130], [0.01, 62], [0.05, 54], [1, 48]], level: [[0, -3], [0.004, 0], [0.3, -4], [0.6, -20], [1, -45]], harmonics: [0, -30, -38] }], [noise(0.25, 1000, 5000, 0.006)]);
export const rhythmSnare = (): Wave => compose(0.22, [boom(215, 185, 0.03, 0.15), boom(355, 330, 0.02, 0.09)], [noise(1, 1800, 11000, 0.14)]);
export const rhythmTom = (hz: number, seconds = 0.5) => (): Wave => compose(seconds, [boom(hz * 1.14, hz * 0.97, 0.12, seconds, -25)], [noise(0.12, 300, 4000, 0.02)]);
export const rhythmRim = (): Wave => compose(0.05, [boom(1700, 1660, 0.01, 0.045), boom(470, 455, 0.01, 0.05)], [noise(0.3, 2000, 9000, 0.006)]);
export const rhythmClaves = (): Wave => compose(0.07, [boom(2510, 2490, 0.01, 0.07)]);
/** Two square waves through a band-pass filter */
export const rhythmCowbell = (): Wave => compose(0.45, [540, 810].map((hz): Glide => ({ hz: [[0, hz]], level: [[0, -3], [0.002, 0], [0.04, -9], [0.45, -45]], harmonics: [0, -60, -11, -60, -18, -60, -24], formants: [[900, 0.9, 6]] })));
/** Six square waves that do not fit together, without their lows */
export const rhythmMetal = (seconds: number, from: number) => (): Wave => compose(seconds, [], [], (data, random) => {
  const steps = [205.3, 304.4, 369.6, 522.7, 540, 800].map(hz => (hz * 1.6) / RATE), phases = steps.map(random), high = 1 - Math.exp((-2 * Math.PI * from) / RATE), fall = 10 ** (-3 / (seconds * RATE));
  let low1 = 0, low2 = 0, low3 = 0, level = 1;
  for (let i = 0; i < data.length; i++) {
    let value = 0;
    steps.forEach((step, k) => { phases[k] += step; value += phases[k] % 1 < 0.5 ? 1 : -1; });
    low1 += high * (value - low1);
    low2 += high * (value - low1 - low2);
    low3 += 0.72 * (value - low1 - low2 - low3);
    data[i] = low3 * level;
    level *= fall;
  }
});

// --- Brushes of wire ---

export const brushTap = (): Wave => compose(0.16, [boom(260, 190, 0.02, 0.07, -8)], [noise(1, 1500, 12000, 0.11, 0, 0.004), noise(0.6, 300, 1800, 0.05)]);
export const brushSlap = (): Wave => compose(0.26, [boom(230, 180, 0.03, 0.14, -7)], [noise(1.2, 900, 9000, 0.16), noise(0.8, 2500, 13000, 0.05)]);
/** A circle on the skin */
export const brushSwirl = (): Wave => compose(1, [], [], (data, random) => {
  addNoise(data, random, noise(1, 1300, 7000, 30, 0, 0.05));
  for (let i = 0; i < data.length; i++) data[i] *= Math.sin((Math.PI * i) / data.length) ** 1.5 * (0.75 + 0.25 * Math.sin((i / RATE) * 41));
});
