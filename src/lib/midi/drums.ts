import { renderStruck } from './additive';
import { inRoom } from './gliding';
import type { Models } from './models';
import { noise } from './percussion';
import { addNoise, createRandom, normalize, RATE, type NoiseBurst, type Wave } from './waves';

export interface Drum {
  wave: (force: number, models: Models) => Wave | null;
  /** It comes from models, and sounds different when it is struck harder */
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

/** A computed drum */
export const drum = (gain: number, pan: number, wave: () => Wave, group?: number): Drum => ({ wave, gain, pan, group });
/** A measured drum. `pitch` moves it, to a larger or smaller one; `spread` is how wide it sounds, 0 to 1 */
export const real = (gain: number, pan: number, name: number | string, { pitch = 1, spread = 0, seconds = 2.5, rings = 1 } = {}, group?: number): Drum => ({
  gain, pan, group, real: true,
  wave: (force, models) => {
    const model = models.drum(String(name), force);
    return model && { ...renderStruck(model, pitch, { seconds, spread, rings }), hz: 0 };
  },
});
/** A drum that is computed for the force of the stroke */
export const played = (gain: number, pan: number, wave: (force: number) => Wave, group?: number): Drum => ({ gain, pan, group, real: true, wave: force => wave(force) });
export const roomy = (dry: Drum, gain: number, seconds: number, wet: number): Drum => ({ ...dry, gain, wave: (force, models) => { const wave = dry.wave(force, models); return wave && inRoom(wave, seconds, wet); } });
export const tom = (hz: number, seconds = 0.6) => () => build(seconds, [[hz * 1.6, hz, 0.05, 1, seconds], [hz * 2.4, hz * 1.6, 0.03, 0.35, seconds * 0.5]], [noise(2, 250, 3500, 0.06)], 1.2);
export const metal = (partials: [number, number][], seconds: number) => () => build(seconds, partials.map(([hz, strength]): Skin => [hz, hz, 0.01, strength, seconds]), [noise(0.3, 3000, 9000, 0.008)]);
