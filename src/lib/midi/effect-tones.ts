// Sound effects that are played on the keys: middle C plays them as they are, other keys faster or slower.
import { barLike, GONG } from './bars';
import { applause } from './collisions';
import { renderStruck } from './additive';
import { compose } from './gliding';
import type { Layer, RealLayer } from './layer';
import { noise } from './percussion';
import { EFFECTS } from './sound-effects';
import { normalize, RATE, type Wave } from './waves';

const C4 = 261.63;

/** Make a sound go on: what follows `to` is taken from before `from`, in seconds */
function endless(wave: Wave, from: number, to: number, fade: number): Wave {
  const begin = Math.round(from * RATE), end = Math.round(to * RATE), length = Math.round(fade * RATE);
  const [data, right] = [wave.data, wave.right].map(side => {
    if (!side) return undefined;
    const out = side.slice(0, end);
    for (let i = 0; i < length; i++) {
      const part = (i / length) * (Math.PI / 2);
      out[end - length + i] = out[end - length + i] * Math.cos(part) + side[begin - length + i] * Math.sin(part);
    }
    return out;
  });
  return { ...wave, data: data!, right, loop: true, loopStart: from };
}

type Loop = [from: number, to: number, fade: number];

/** An effect by its key in the set of sound effects */
export const effect = (key: number, loop?: Loop, extra: Partial<Layer> = {}): Layer => ({
  wave: () => { const made = EFFECTS[key][1](); return { ...(loop ? endless(made, ...loop) : made), hz: C4 }; }, cutoff: 18000, release: loop ? 0.5 : 0.3, ...extra,
});
/** It starts again from the beginning while the key is held */
export const repeated = (key: number, extra: Partial<Layer> = {}): Layer => ({ wave: () => ({ ...EFFECTS[key][1](), loop: true, hz: C4 }), cutoff: 18000, release: 0.5, ...extra });
export const sound = (make: () => Wave, extra: Partial<Layer> = {}): Layer => ({ wave: () => ({ ...make(), hz: C4 }), cutoff: 18000, release: 0.3, ...extra });

export const BREATH = (): Wave => compose(0.75, [], [noise(1, 500, 2600, 0.5, 0, 0.16), noise(0.5, 2600, 7000, 0.35, 0.02, 0.14)]);
export const applauding = (): Wave => endless(applause(7, 70), 1.2, 3, 0.5);

/** An electronic telephone: two tones in quick turns */
export const warble = (): Wave => {
  const data = new Float32Array(3 * RATE);
  let phase = 0;
  for (let i = 0; i < data.length; i++) {
    const t = i / RATE, hz = Math.floor(t * 32) % 2 ? 1400 : 1120;
    phase += (2 * Math.PI * hz) / RATE;
    data[i] = t < 1.6 ? (Math.sin(phase) + 0.3 * Math.sin(3 * phase)) * Math.min(1, t * 200, (1.6 - t) * 100) : 0;
  }
  return { data: normalize(data), hz: C4, loop: true };
};

/** A clapper between two gongs, for two seconds of four */
export const telephone: RealLayer = {
  ...barLike(GONG), release: 0.2,
  wave: demand => {
    const gongs = [1180, 1490].map(hz => barLike(GONG).wave({ ...demand, hz, force: 0.9 }).data), data = new Float32Array(4 * RATE);
    for (let stroke = 0; stroke < 44; stroke++) {
      const first = Math.round((stroke / 22 + (stroke % 3) * 0.0015) * RATE), gong = gongs[stroke % 2], gain = 0.8 + 0.2 * Math.sin(stroke * 7);
      for (let i = 0; i < gong.length && first + i < data.length; i++) data[first + i] += gong[i] * gain;
    }
    return { data: normalize(data), hz: C4, loop: true };
  },
};

/** A cymbal that is heard backwards */
export const reverseCymbal: RealLayer = {
  wave: ({ models }) => {
    const { data, right } = renderStruck(models.drum('49', 0.9), 1, { seconds: 2.2, spread: 0.8 });
    data.reverse(); right?.reverse();
    return { data, right, hz: C4, loop: false };
  },
  real: true, release: 0.15,
};
