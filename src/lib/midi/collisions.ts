// Percussion that does not just ring: beads that fall through a gourd, a stick that jumps over the notches of a guiro, pins
// that rattle in a wooden box, a ball that dances in a whistle. Each collision is a stroke of its own on what resonates.
import { createRandom, normalize, RATE, type Wave } from './waves';

const TAU = 2 * Math.PI;
/** How much darker the softest strokes are, in dB for every octave */
const SOFT_TILT = 4;
/** Seconds in which a bell starts */
const STROKE = 0.0015;
const gainOf = (dB: number): number => 10 ** (dB / 20);

/** What resonates: Hz, quality, strength */
type Resonance = [hz: number, quality: number, strength: number];

function resonate(input: Float32Array, resonances: Resonance[], direct = 0): Float32Array {
  const out = input.map(value => value * direct);
  for (const [hz, quality, strength] of resonances) {
    const g = Math.tan((Math.PI * hz) / RATE), a1 = 1 / (1 + g * (g + 1 / quality)), a2 = g * a1;
    let s1 = 0, s2 = 0;
    for (let i = 0; i < input.length; i++) {
      const v3 = input[i] - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + g * a2 * v3;
      s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
      out[i] += (v1 / quality) * strength;
    }
  }
  return out;
}

/** A collision: seconds at which it is, how strong, and seconds for which the two touch */
type Hit = [start: number, strength: number, contact: number];

function collide(seconds: number, hits: Hit[], random: () => number): Float32Array {
  const data = new Float32Array(Math.ceil(seconds * RATE));
  for (const [start, strength, contact] of hits) {
    const c = Math.exp(-1 / (contact * RATE)), first = Math.round(start * RATE), end = Math.min(data.length, first + Math.ceil(contact * 7 * RATE));
    for (let i = first, level = strength; i < end; i++) { data[i] += (random() * 2 - 1) * level; level *= c; }
  }
  return data;
}

function finish(data: Float32Array): Wave {
  const fade = Math.round(Math.min(0.01 * RATE, data.length / 5));
  for (let i = 0; i < fade; i++) data[data.length - 1 - i] *= i / fade;
  return { data: normalize(data), hz: 0, loop: false };
}

/** Beads in a vessel. `swing` tells how fast they move, from 0 to 1, over time; the more so the more of them collide */
function beads(seconds: number, perSecond: number, contact: number, swing: (t: number) => number, resonances: Resonance[], direct: number): Wave {
  const random = createRandom(perSecond), hits: Hit[] = [];
  for (let t = 0; t < seconds; t += -Math.log(random() + 1e-9) / perSecond) {
    const speed = swing(t);
    if (random() < speed) hits.push([t, speed * (0.25 + random() ** 2), contact * (0.6 + random() * 0.8)]);
  }
  return finish(resonate(collide(seconds, hits, random), resonances, direct));
}
const surge = (t: number, peak: number, rise: number, fall: number): number => (t < peak ? Math.exp(-(((t - peak) / rise) ** 2)) : Math.exp(-(t - peak) / fall));

/** Seeds that are thrown against the front of a gourd, after a softer stroke against its back */
export const shaker = (size = 1) => (force: number): Wave =>
  beads(0.16, 5200, 0.0004, t => 0.25 * surge(t, 0.012, 0.01, 0.012) + surge(t, 0.045, 0.014, 0.018 + force * 0.006), [[5200 * size, 2.2, 1], [8200 * size, 2.5, 0.9], [3100 * size, 3, 0.25]], 0.12);
/** Steel beads that are turned on a ribbed cylinder */
export const cabasa = (force: number): Wave =>
  beads(0.14, 9000, 0.00022, t => surge(t, 0.022, 0.013, 0.02 + force * 0.008), [[7200, 1.8, 0.8], [11500, 2, 1], [4300, 3, 0.3]], 0.25);

/** A stick that jumps from notch to notch: the strokes come at the pace of the hand, and the gourd resonates */
function notches(seconds: number, count: number, pace: (part: number) => number, force: number): Wave {
  const random = createRandom(count), hits: Hit[] = [], steps = Array.from({ length: count }, (_, i) => 1 / pace(i / count)), total = steps.reduce((sum, step) => sum + step, 0);
  let t = 0;
  for (let i = 0; i < count; i++) {
    const part = i / count, speed = pace(part);
    hits.push([t, (0.55 + 0.45 * random()) * speed ** 0.6 * Math.min(1, 0.4 + part * 6), 0.0005 + 0.0003 * random()]);
    t += (steps[i] / total) * seconds * (0.94 + random() * 0.12);
  }
  return finish(resonate(collide(seconds + 0.06, hits, random), [[1150, 7, 0.5], [2350, 9, 1], [3600, 8, 0.9 + force * 0.4], [5400, 6, 0.5]], 0.1));
}
export const guiroShort = (force: number): Wave => notches(0.085, 11, part => 0.7 + part, force);
export const guiroLong = (force: number): Wave => notches(0.42, 34, part => 0.75 + 0.9 * part ** 2, force);

/** A ball that swings and strikes a box, in which loose pins rattle: fewer and fewer, and each on its own */
export function vibraslap(force: number): Wave {
  const random = createRandom(58), hits: Hit[] = [[0, 2 + force, 0.0015]], swing = 24;
  for (let t = 0.004; t < 1.1; t += 1 / swing / (1 + 0.15 * (t / 1.1))) {
    const level = Math.exp(-t / 0.33);
    for (let pin = 0; pin < 7; pin++) hits.push([t + random() * 0.012, level * (0.3 + random() * 0.9), 0.0004 + random() * 0.0004]);
  }
  return finish(resonate(collide(1.3, hits, random), [[1900, 14, 0.8], [2750, 16, 1], [3900, 12, 0.7], [5600, 8, 0.4], [520, 9, 0.35]], 0.05));
}

/** Two hard sticks; the lower one lies in the hollow of a hand */
export function claves(force: number): Wave {
  const data = collide(0.25, [[0, 0.5 + force * 0.3, 0.0003]], createRandom(75)), out = new Float32Array(data.length);
  // Bending modes of a round bar that is free at both ends
  for (const [ratio, strength, seconds] of [[1, 1, 0.11], [2.756, 0.16 + force * 0.1, 0.035], [5.404, 0.05 + force * 0.05, 0.018]]) {
    const turn = (TAU * 2480 * ratio) / RATE, c = 10 ** (-3 / (seconds * RATE));
    for (let i = 0, gain = strength; i < out.length; i++) { out[i] += Math.sin(i * turn) * gain * Math.min(1, i / 12); gain *= c; }
  }
  resonate(data, [[1250, 5, 0.6], [5200, 4, 0.4]], 0.05).forEach((value, i) => { out[i] += value; });
  return finish(out);
}

/** A referee's whistle: the ball inside covers the opening again and again, which lowers the pitch and takes strength away */
export function peaWhistle(hz: number, seconds: number): (force: number) => Wave {
  return force => {
    const size = Math.ceil(seconds * RATE), data = new Float32Array(size), random = createRandom(Math.round(hz)), air = new Float32Array(size);
    let phase = 0, second = 0, ball = 0, pace = 38, drift = 0;
    for (let i = 0; i < size; i++) {
      const t = i / RATE, pressure = (1 - Math.exp(-t / 0.012)) * Math.min(1, (seconds - t) / 0.035);
      if (!(i % 64)) { drift += (random() - 0.5) * 0.25 - drift * 0.03; pace = (36 + force * 8) * (1 + 0.12 * drift); }
      ball += (TAU * pace) / RATE;
      const covered = (0.5 - 0.5 * Math.cos(ball)) ** 1.5 * Math.min(1, t / 0.05);
      const own = (TAU * hz * (0.94 + 0.06 * pressure) * (1 - 0.035 * covered + 0.004 * drift)) / RATE;
      phase += own; second += own * 1.187; // a whistle has two chambers that are out of tune
      const strength = pressure * (1 - 0.62 * covered);
      data[i] = strength * (Math.sin(phase) + 0.45 * Math.sin(second) + 0.1 * Math.sin(2 * phase) + 0.06 * Math.sin(phase + second));
      air[i] = (random() * 2 - 1) * pressure * (0.5 + 0.5 * covered);
    }
    resonate(air, [[hz, 6, 1.2], [hz * 2.4, 2, 0.5]], 0.03).forEach((value, i) => { data[i] += value * 0.5; });
    return finish(data);
  };
}

/** One of many bells: seconds until it is struck, Hz, dB, seconds until it has died away */
interface Ping { start: number; hz: number; level: number; decay: number }

/** A row of small brass bars or bells from large to small, over which a stick is drawn */
export function bellTree(force: number): Wave {
  const random = createRandom(84), pings: Ping[] = [];
  for (let bell = 0; bell < 27; bell++) {
    const part = bell / 26, hz = 1900 * 4.3 ** part * (1 + (random() - 0.5) * 0.03), start = part ** 1.15 * 0.95 + random() * 0.012, loud = -4 * random();
    for (const [ratio, dB, seconds] of [[1, 0, 2.2], [2.76, -9, 0.9], [5.4, -18, 0.35]]) if (hz * ratio < 17000) pings.push({ start, hz: hz * ratio, level: loud + dB, decay: seconds * (1.2 - 0.6 * part) });
  }
  return renderPings(pings, force, 3, 0.8);
}

/** Bells that are struck one after another, from one side to the other */
function renderPings(pings: Ping[], force: number, seconds: number, spread: number): Wave {
  const size = Math.ceil(seconds * RATE), left = new Float32Array(size), right = new Float32Array(size), random = createRandom(pings.length);
  const last = pings[pings.length - 1].start || 1;
  for (const { start, hz, level, decay } of pings) {
    const first = Math.round(start * RATE), turn = (TAU * hz) / RATE, c = 10 ** (-3 / (decay * RATE)), side = spread * ((2 * start) / last - 1 + (random() - 0.5) * 0.6);
    const place = Math.max(-1, Math.min(1, side)), toLeft = Math.sqrt((1 - place) / 2), toRight = Math.sqrt((1 + place) / 2);
    let gain = gainOf(level - (1 - force) * SOFT_TILT * Math.max(0, Math.log2(hz / 2000)));
    const end = Math.min(size, first + Math.ceil(decay * 1.2 * RATE));
    for (let i = first; i < end; i++) {
      const value = Math.sin((i - first) * turn) * gain * Math.min(1, (i - first) / (STROKE * RATE));
      left[i] += value * toLeft; right[i] += value * toRight;
      gain *= c;
    }
  }
  const fade = Math.round(size * 0.2);
  for (const data of [left, right]) for (let i = 0; i < fade; i++) data[size - 1 - i] *= i / fade;
  normalize(left, right);
  return { data: left, right, hz: 0, loop: false };
}

/** An audience: many pairs of hands, each at a pace of its own, that start together and stop one by one */
export function applause(seconds: number, people: number): Wave {
  const size = Math.ceil(seconds * RATE), sides = [new Float32Array(size), new Float32Array(size)], random = createRandom(people);
  for (let person = 0; person < people; person++) {
    const pace = 0.17 + random() * 0.14, until = seconds * (0.45 + 0.5 * random()), near = 0.25 + 0.75 * random() ** 2, hollow = 700 + random() * 1500, place = random();
    const g = Math.tan((Math.PI * hollow) / RATE), damping = 0.7, a1 = 1 / (1 + g * (g + damping)), shares = [Math.sqrt(1 - place), Math.sqrt(place)];
    for (let t = random() * 0.35; t < until; t += pace * (0.9 + random() * 0.2)) {
      const first = Math.floor(t * RATE), length = Math.min(size - first, Math.round(0.03 * RATE)), c = Math.exp(-1 / ((0.004 + random() * 0.004) * RATE)), swell = Math.min(1, 0.3 + t);
      let level = near * swell, s1 = 0, s2 = 0;
      for (let i = 0; i < length; i++) {
        const input = (random() * 2 - 1) * level, v3 = input - s2, v1 = a1 * (s1 + g * v3), v2 = s2 + g * v1;
        s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
        const value = v1 + 0.25 * input;
        sides[0][first + i] += value * shares[0]; sides[1][first + i] += value * shares[1];
        level *= c;
      }
    }
  }
  const [data, right] = sides, fade = Math.round(size * 0.3);
  for (const side of sides) for (let i = 0; i < fade; i++) side[size - 1 - i] *= i / fade;
  normalize(data, right);
  return { data, right, hz: 0, loop: false };
}
