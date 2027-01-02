// A sitar. Its strings lie on a wide, slightly curved bridge that they keep touching while they swing: that takes strength
// from the low harmonics and gives it to the high ones, a shimmer that sets in after the stroke and sinks as the note dies away.
import { createRandom, normalize, RATE, type Wave } from './waves';

const TAU = 2 * Math.PI, BLOCK = 64, TOP_HZ = 12000, HARMONICS = 40;
/** Loudest moment of the strings, and how much a low-pass filter follows them */
const STRINGS = 2.2, DARKER = 0.45;
/** The shimmer: Hz at the start and after it has sunk, seconds in which it sinks and sets in, width in octaves, dB against the string */
const SHIMMER = { from: 4200, to: 1500, sinks: 0.9, sets: 0.06, width: 0.95, dB: -13 };
/** The string is sharp as long as it swings wide: cents, seconds */
const SHARP = 9, SETTLES = 0.07;
/** Strings under the frets that nobody plucks and that join in: ratio to the note, dB, seconds until they are loudest */
const SYMPATHETIC: [ratio: number, dB: number, rise: number][] = [[1, -25, 0.25], [1.5, -37, 0.4], [2, -28, 0.35], [3, -38, 0.5]];

/** `strings`: the plucked strings without the bridge */
export function sitar(hz: number, strings: Wave): Wave {
  const rings = Math.min(11, 8.5 * (220 / hz) ** 0.4), seconds = Math.min(5, rings), size = Math.ceil(seconds * RATE), data = new Float32Array(size), random = createRandom(Math.round(hz * 16));
  const add = (ratio: number, cents: number, gainAt: (t: number) => number): void => {
    const base = (TAU * hz * ratio * 2 ** (cents / 1200)) / RATE;
    let phase = random() * 0.5, gain = 0;
    for (let start = 0; start < size; start += BLOCK) {
      const t = (start + BLOCK) / RATE, next = gainAt(t), change = (next - gain) / BLOCK, turn = base * 2 ** ((SHARP * Math.exp(-t / SETTLES)) / 1200);
      for (let i = start, end = Math.min(size, start + BLOCK); i < end; i++) { data[i] += Math.sin(phase) * gain; gain += change; phase += turn; }
      gain = next;
    }
  };
  const fallOf = (time: number) => (t: number): number => 10 ** ((-3 * t) / time);
  // The pick and the strings as the model has them, a little darker than they are
  let low = 0, loudest = 0;
  for (let i = 0; i < Math.min(size, strings.data.length); i++) { low += DARKER * (strings.data[i] - low); data[i] = low; loudest = Math.max(loudest, Math.abs(low)); }
  for (let i = 0; i < size; i++) data[i] *= STRINGS / loudest;
  for (let k = 2; k <= HARMONICS && k * hz < TOP_HZ; k++) {
    const slow = fallOf((rings * 1.25) / (1 + 0.15 * (k - 1))), uneven = 10 ** (((random() - 0.5) * 7) / 20), at = k * hz;
    const shimmer = (t: number): number => {
      const middle = SHIMMER.to * (SHIMMER.from / SHIMMER.to) ** Math.exp(-t / SHIMMER.sinks), away = Math.log2(at / Math.max(middle, hz * 2.5)) / SHIMMER.width;
      return 10 ** (SHIMMER.dB / 20) * uneven * Math.exp(-away * away) * (1 - Math.exp(-t / SHIMMER.sets)) * slow(t);
    };
    // Two ways to swing, along the bridge and across it, that are hardly out of tune
    add(k, -0.9, t => 0.62 * shimmer(t));
    add(k, 0.9, t => 0.38 * shimmer(t));
  }
  for (const [ratio, dB, rise] of SYMPATHETIC) for (let k = 1; k <= 6 && ratio * k * hz < TOP_HZ; k++) {
    const gain = 10 ** (dB / 20) * k ** -0.8, fall = fallOf(rings);
    add(ratio * k, (random() - 0.5) * 3, t => gain * (1 - Math.exp(-t / rise)) * fall(t));
  }
  const fade = Math.round(size * 0.25);
  for (let i = 0; i < fade; i++) data[size - 1 - i] *= i / fade;
  return { data: normalize(data), hz, loop: false };
}
