import { findDrum } from './drum-sets';
import { isReal } from './layer';
import type { Models } from './models';
import { TONES } from './tone-map';
import { DRUM_VOICING, voicingOf, voiced } from './voicing';
import type { Wave } from './waves';

/** Names a sound: a layer of an instrument, or a drum when `layer` is null */
export interface SoundKey {
  /** The tone, or the drum set */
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

export const hzOf = (key: number): number => 440 * 2 ** ((key - 69) / 12);

export function soundOfTone(tone: number, index: number, pitch: number, velocity: number): SoundKey {
  const force = isReal(TONES[tone][index]) ? forceOf(velocity) : 1;
  return { program: tone, layer: index, key: Math.round(pitch / KEYS_PER_SOUND) * KEYS_PER_SOUND, force };
}

export const soundOfDrum = (program: number, key: number, velocity: number): SoundKey =>
  ({ program, layer: null, key, force: findDrum(program, key)?.real ? forceOf(velocity) : 1 });

export const nameOf = ({ program, layer, key, force }: SoundKey): string => [program, layer, key, force].join(' ');

/** Null for a key without a drum */
export function computeSound({ program, layer, key, force }: SoundKey, models: Models): Wave | null {
  if (layer === null) {
    const wave = findDrum(program, key)?.wave(force, models);
    return wave ? voiced(wave, DRUM_VOICING[key]) : null;
  }
  const tone = TONES[program][layer], hz = hzOf(key);
  return voiced(isReal(tone) ? tone.wave({ hz, key, force, models }) : tone.wave(hz), voicingOf(program));
}
