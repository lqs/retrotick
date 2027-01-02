import type { Models } from './models';
import type { Wave } from './waves';

/** What a sound is computed for */
export interface Demand {
  hz: number;
  /** Fractional MIDI key of that pitch */
  key: number;
  /** How hard it is played, 0 to 1 */
  force: number;
  models: Models;
}

/** One of the sounds that make up an instrument, and how it is played */
export interface Layer {
  /** Compute the sound for a pitch in Hz */
  wave: (hz: number) => Wave;
  gain?: number;
  semitones?: number;
  cents?: number;
  /** -1 (left) to 1 */
  pan?: number;
  /** Seconds */
  attack?: number;
  decay?: number;
  /** Level that is held after the decay */
  sustain?: number;
  release?: number;
  /** Low-pass filter in Hz, how many octaves lower it starts, and how many seconds it takes to open */
  cutoff?: number;
  opens?: number;
  opening?: number;
  /** Cents of vibrato that come by themselves after half a second */
  vibrato?: number;
  /** Depth of a tremolo, 0 to 1 */
  tremolo?: number;
  delay?: number;
  /** It sounds when the key is released, as a jack that falls back */
  atRelease?: boolean;
  /** A note that follows another without a gap goes on with the same breath or bow: it has no attack of its own */
  legato?: boolean;
}

/** A layer that is modelled: its sound changes with the force, and its attack is part of it */
export interface RealLayer extends Omit<Layer, 'wave'> {
  wave: (demand: Demand) => Wave;
  real: true;
}

export type Tone = (Layer | RealLayer)[];

export const isReal = (layer: Layer | RealLayer): layer is RealLayer => 'real' in layer;

/** The same sound twice, a little out of tune and on both sides */
export const detuned = <T extends Layer | RealLayer>(layer: T, cents: number, width = 0.4): T[] =>
  [-1, 1].map(side => ({ ...layer, gain: (layer.gain ?? 1) * 0.7, cents: (layer.cents ?? 0) + side * cents, pan: side * width }));
