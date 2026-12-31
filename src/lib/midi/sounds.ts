import { findDrum } from './drums';
import type { Measurements } from './measured';
import type { RealLayer } from './real-tones';
import { TONES, type Layer } from './tones';
import type { Wave } from './waves';

/** Names a sound: a layer of an instrument, or a drum when `layer` is null */
export interface SoundKey {
  program: number;
  layer: number | null;
  /** Key for which it is computed */
  key: number;
  /** 0 to 1 */
  force: number;
}

/** One computed sound serves this many keys */
const KEYS_PER_SOUND = 3;
/** The forces for which sounds are computed, and the velocity up to which each one serves */
const FORCES: [velocity: number, force: number][] = [[60, 0.25], [96, 0.6], [127, 0.95]];
const forceOf = (velocity: number): number => FORCES.find(([up]) => velocity <= up)![1];

export const isReal = (layer: Layer | RealLayer): layer is RealLayer => 'real' in layer;
export const hzOf = (key: number): number => 440 * 2 ** ((key - 69) / 12);

export function soundOfTone(program: number, index: number, pitch: number, velocity: number): SoundKey {
  const force = isReal(TONES[program][index]) ? forceOf(velocity) : 1;
  return { program, layer: index, key: Math.round(pitch / KEYS_PER_SOUND) * KEYS_PER_SOUND, force };
}

export const soundOfDrum = (program: number, key: number, velocity: number): SoundKey =>
  ({ program, layer: null, key, force: findDrum(program, key)?.real ? forceOf(velocity) : 1 });

export const nameOf = ({ program, layer, key, force }: SoundKey): string => [program, layer, key, force].join(' ');

/** Null for a key without a drum */
export function computeSound({ program, layer, key, force }: SoundKey, measurements: Measurements): Wave | null {
  if (layer === null) return findDrum(program, key)?.wave(force, measurements) ?? null;
  const tone = TONES[program][layer], hz = hzOf(key);
  return isReal(tone) ? tone.wave({ hz, key, force, measurements }) : tone.wave(hz);
}
