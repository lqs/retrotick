// A jet of air that is blown over an edge. It swings into the tube and out again, and the tube answers with its modes: that
// keeps the jet swinging, and how far it can swing limits the sound. The turbulence of the breath excites the same modes, so
// the breath has the pitch of the note.
import { createRandom, normalize, RATE, type Wave } from './waves';

export interface Pipe {
  /** Modes of the tube: multiple of the pitch, quality, and how well it sounds outside */
  modes: [ratio: number, quality: number, radiation: number][];
  /** How strongly the jet is driven, and how far it lies off the edge, which gives even harmonics */
  drive: number;
  offset: number;
  /** Turbulence against the jet, the part of it that is heard directly, and how much more there is at the start */
  breath: number;
  hiss: number;
  chiff: number;
  /** Seconds until the breath is there */
  attack: number;
}

/** How well the jet itself is heard, next to the tube */
const JET = 0.06;
/** How far the air swings at the very start, against a full note */
const TONGUE = 0.25;
const BEFORE_LOOP = 0.7, LOOP = 3.2, FADE = 0.25, TAU = 2 * Math.PI;

/** The pitch at which it settles: how fast the phase of the lowest mode turns, measured over longer and longer times */
function pitchOf(data: Float32Array, from: number, near: number): number {
  let hz = near;
  for (const apart of [3 / near, 0.03, 0.4]) {
    const window = Math.round(RATE * Math.max(0.08, 10 / near)), step = (TAU * hz) / RATE;
    const phases = [0, Math.round(apart * RATE)].map(shift => {
      let re = 0, im = 0;
      for (let i = 0; i < window; i++) {
        const value = data[from + shift + i] * (0.5 - 0.5 * Math.cos((TAU * i) / window)), angle = (i + shift) * step;
        re += value * Math.cos(angle); im -= value * Math.sin(angle);
      }
      return Math.atan2(im, re);
    });
    const turned = phases[1] - phases[0];
    hz += Math.atan2(Math.sin(turned), Math.cos(turned)) / (TAU * (Math.round(apart * RATE) / RATE));
  }
  return hz;
}

export function blow({ modes, drive, offset, breath, hiss, chiff, attack }: Pipe, hz: number, force: number): Wave {
  const begin = Math.round(BEFORE_LOOP * RATE), fade = Math.round(FADE * RATE), period = RATE / hz;
  const size = begin + Math.round(LOOP * RATE) + 2 * Math.ceil(period), out = new Float32Array(size), random = createRandom(Math.round(hz)), rest = Math.tanh(offset);
  const tubes = modes.filter(([ratio]) => ratio * hz < RATE * 0.4).map(([ratio, quality, radiation]) => {
    const g = Math.tan((Math.PI * ratio * hz) / RATE);
    return { g, a1: 1 / (1 + g * (g + 1 / quality)), damping: 1 / quality, radiation, steers: ratio ** -2.5, s1: 0, s2: 0 };
  });
  // The tongue lets the breath go at once, which sets the air in the tube moving
  if (tubes.length) tubes[0].s1 = TONGUE / tubes[0].damping;
  // The jet needs time to reach the edge, so that it follows slow waves better than fast ones: the lowest mode leads
  const push = drive * (0.75 + 0.5 * force);
  let inside = 0, air = 0, before = 0, flow = 0;
  for (let i = 0; i < size; i++) {
    const t = i / RATE, pressure = 1 - Math.exp(-t / attack), white = random() * 2 - 1;
    air += 0.35 * (white - air);
    flow += (TAU * 1.5 / RATE) * ((random() * 2 - 1) * 9 - flow); // no breath is quite steady
    const gusts = 1 + chiff * Math.exp(-t / (attack * 1.5));
    const jet = pressure * (1 + 0.1 * flow) * (Math.tanh(push * inside + offset) - rest + breath * gusts * air);
    inside = 0;
    let heard = 0;
    for (const tube of tubes) {
      const v3 = jet - tube.s2, v1 = tube.a1 * (tube.s1 + tube.g * v3), v2 = tube.s2 + tube.g * v1;
      tube.s1 = 2 * v1 - tube.s1; tube.s2 = 2 * v2 - tube.s2;
      const answer = v1 * tube.damping;
      inside += answer * tube.steers; heard += answer * tube.radiation;
    }
    const sharp = white - before; // turbulence sounds brighter outside
    before = white;
    out[i] = Math.min(1, t / attack) * (heard + JET * jet + hiss * pressure * gusts * (0.6 * air + 0.2 * sharp));
  }
  // The loop ends where the wave is as it was before its start
  const from = begin - fade;
  let best = -Infinity, length = 0;
  for (let shift = 0; shift <= Math.ceil(period); shift++) {
    const candidate = Math.round(LOOP * RATE) + shift;
    let same = 0;
    for (let i = 0; i < fade; i += 3) same += out[from + i] * out[from + candidate + i];
    if (same > best) { best = same; length = candidate; }
  }
  const end = begin + length, data = out.slice(0, end);
  for (let i = 0; i < fade; i++) data[end - fade + i] += (i / fade) * (out[from + i] - data[end - fade + i]);
  return { data: normalize(data), hz: pitchOf(data, begin, hz), loop: true, loopStart: begin / RATE };
}

/** Closed at the bottom, so it answers only to the odd harmonics */
export const PAN_PIPE: Pipe = { modes: [[1, 28, 1], [3.02, 34, 1.5], [5.06, 36, 1.4], [7.1, 36, 1]], drive: 2.6, offset: 0.5, breath: 0.5, hiss: 0.2, chiff: 2.5, attack: 0.022 };
/** A bottle has one resonance, that of the air in its neck */
export const BOTTLE: Pipe = { modes: [[1, 16, 1], [6.3, 12, 0.3]], drive: 1.9, offset: 0.4, breath: 0.9, hiss: 0.4, chiff: 1.2, attack: 0.05 };
/** A thick bamboo that is open at both ends, blown sharply over a slanted edge */
export const BAMBOO: Pipe = { modes: [[1, 24, 1], [2.005, 30, 2], [3.012, 32, 2.4], [4.02, 32, 1.8], [5.03, 30, 1.4], [6.05, 28, 1]], drive: 4, offset: 0.6, breath: 0.75, hiss: 0.3, chiff: 3, attack: 0.035 };
/** The mouth of someone who whistles */
export const LIPS: Pipe = { modes: [[1, 45, 1], [2.3, 10, 0.25]], drive: 1.7, offset: 0.2, breath: 0.1, hiss: 0.02, chiff: 0.6, attack: 0.03 };
