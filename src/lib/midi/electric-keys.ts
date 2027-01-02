// Electric pianos: what swings in front of a pickup, and what the pickup makes of it.
import { createRandom, normalize, RATE, type Wave } from './waves';

const TAU = 2 * Math.PI, OVERSAMPLING = 2;
const decay = (seconds: number, rate: number): number => 10 ** (-3 / (seconds * rate));

/** Something that swings: ratio to the pitch, how far, seconds until it has died away */
type Swing = [ratio: number, width: number, seconds: number];

/** `pickup`: voltage for a deflection and its speed, both 1 when it swings as far as it can */
function amplified(hz: number, seconds: number, swings: Swing[], knock: number, pickup: (x: number, speed: number) => number, top: number): Wave {
  const rate = RATE * OVERSAMPLING, size = Math.ceil(seconds * RATE), data = new Float32Array(size), random = createRandom(Math.round(hz));
  const parts = swings.filter(([ratio]) => ratio * hz < RATE * 0.45).map(([ratio, width, time]) => ({ turn: (TAU * ratio * hz) / rate, width, c: decay(time, rate), phase: 0, ratio }));
  const smooth = 1 - Math.exp((-TAU * top) / rate), blocked = 1 - Math.exp((-TAU * 25) / rate);
  let low1 = 0, low2 = 0, steady = 0, thump = knock;
  for (let i = 0; i < size; i++) {
    let sum = 0;
    for (let s = 0; s < OVERSAMPLING; s++) {
      let x = 0, speed = 0;
      for (const part of parts) {
        x += Math.sin(part.phase) * part.width; speed += Math.cos(part.phase) * part.width * part.ratio;
        part.phase += part.turn; part.width *= part.c;
      }
      const value = pickup(x, speed) + (random() - 0.5) * thump;
      thump *= 1 - 700 / rate;
      low1 += smooth * (value - low1); low2 += smooth * (low1 - low2);
      sum += low2;
    }
    steady += blocked * OVERSAMPLING * (sum - steady);
    data[i] = (sum - steady) * Math.min(1, i / 40);
  }
  const fade = Math.round(size * 0.15);
  for (let i = 0; i < fade; i++) data[size - 1 - i] *= i / fade;
  return { data: normalize(data), hz, loop: false };
}
const ringsFor = (at261: number, hz: number): number => Math.min(at261 * 2, at261 * (261.6 / hz) ** 0.55);

/**
 * A hammer strikes a thin steel tine, whose field in front of a magnet changes the more steeply the nearer it comes. Struck
 * softly it swings where the field is even, and gives almost a pure tone; struck hard it barks.
 */
export function tinePiano(hz: number, force: number): Wave {
  const width = (0.1 + 0.5 * force) * Math.min(1.25, (400 / hz) ** 0.3), seconds = ringsFor(6.5, hz), from = 0.42;
  return amplified(hz, Math.min(6, seconds), [[1, width, seconds], [1.003, width * 0.25, seconds * 1.5], [6.27, 0.02 * (0.3 + force), 0.55], [17.5, 0.004 * force, 0.14]], 0.05 + 0.1 * force,
    (x, speed) => { const near = (x - from) * 1.6, field = 1 + near * near; return (-2 * near * speed) / (field * field); }, 4000);
}

/** A steel reed that swings between the plates of a condenser: its charge follows from the gap, so strong notes growl */
export function reedPiano(hz: number, force: number): Wave {
  const width = 0.24 + 0.6 * force, seconds = ringsFor(3.2, hz);
  return amplified(hz, Math.min(4, seconds), [[1, width * 0.85, seconds], [6.27, 0.02 + 0.03 * force, 0.16]], 0.08 + 0.12 * force, x => 1 / (1 - 0.92 * Math.max(-1, Math.min(0.98, x))), 4200);
}

/** A digital piano, in which one oscillator turns the phase of another. Strokes: share, ratio of the modulator, how far, seconds of its decay */
export function phasePiano(hz: number, force: number, tine = 1): Wave {
  const seconds = Math.min(6, ringsFor(6, hz)), size = Math.ceil(seconds * RATE), data = new Float32Array(size), right = new Float32Array(size);
  const pairs = [[0.55, 1, 0.7 + force * 1.5, 1.6, -0.3], [0.45, 1, 0.5 + force * 1.3, 2.2, 0.35], [0.24 * tine * (0.3 + force), 14, 0.5 + force * 0.9, 0.35, 0.1]];
  pairs.forEach(([share, ratio, far, falls, side], index) => {
    if (ratio * hz > RATE * 0.45) return;
    const own = hz * (1 + (index - 1) * 0.0009), turn = (TAU * own) / RATE, c = decay(falls * (261.6 / hz) ** 0.3 * 2, RATE), fall = decay(index === 2 ? 1.1 : seconds, RATE);
    let phase = 0, other = 0, index2 = far * Math.min(1, (900 / hz) ** 0.5), gain = share;
    for (let i = 0; i < size; i++) {
      const value = Math.sin(phase + index2 * Math.sin(other)) * gain * Math.min(1, i / 60);
      data[i] += value * (1 - side); right[i] += value * (1 + side);
      phase += turn; other += turn * ratio; index2 *= c; gain *= fall;
    }
  });
  const fade = Math.round(size * 0.15);
  for (const channel of [data, right]) for (let i = 0; i < fade; i++) channel[size - 1 - i] *= i / fade;
  normalize(data, right);
  return { data, right, hz, loop: false };
}
