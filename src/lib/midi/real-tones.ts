import { describe, renderStruck, renderSustained, type StruckOptions, type SustainedOptions } from './additive';
import type { Measurements } from './measured';
import { formantGain, type Formant, type Wave } from './waves';

/** What a sound is computed for */
export interface Demand {
  hz: number;
  /** Fractional MIDI key of that pitch */
  key: number;
  /** How hard it is played, 0 to 1 */
  force: number;
  measurements: Measurements;
}

/** How a layer of an instrument is computed from measurements, and how it is released */
export interface RealLayer {
  wave: (demand: Demand) => Wave;
  /** The sound changes with the force, and its attack is part of it */
  real: true;
  release: number;
  gain?: number;
  semitones?: number;
  cents?: number;
  pan?: number;
  tremolo?: number;
  attack?: number;
}

type Extra = Partial<Omit<RealLayer, 'wave' | 'real'>>;

/** An instrument that is struck or plucked. `shift`: semitones from the pitch to the key at which it was measured */
export const struckLike = (name: string, options: StruckOptions = {}, extra: Extra = {}): RealLayer => ({
  wave: ({ hz, key, force, measurements }) => renderStruck(measurements.tone(name, key, force), hz, options), real: true, release: 0.25, ...extra,
});

/** Instrument that sounds as long as its key is held. `like` moves the measurements by semitones, to a larger or smaller body */
export const heldLike = (name: string, options: SustainedOptions = {}, extra: Extra = {}, like = 0): RealLayer => ({
  wave: ({ hz, key, force, measurements }) => renderSustained(measurements.tone(name, key + like, force), hz, options), real: true, release: 0.12, ...extra,
});

/** Several singers. A voice is the buzz of the vocal folds, 12 dB weaker an octave higher, in the resonances of the mouth */
export const singers = (formants: Formant[], extra: Extra = {}, attack = 0.12, breath = 0.012): RealLayer => ({
  wave: ({ hz, force }) => renderSustained(
    describe(k => k ** (-1.75 + force * 0.5) * formantGain(formants, k * hz), at => breath * formantGain(formants, at) * (at < 200 ? 0 : 1), attack), hz,
    { players: 5, apart: 9, vibrato: 28, rate: 5.4, delay: 0.2, shimmer: 1.5, unsteady: 1.5 }),
  real: true, release: 0.4, ...extra,
});

/** Tone wheels: harmonics that hardly change, and a loudspeaker that turns */
export const toneWheels = (bars: number[], turns: number, extra: Extra = {}): RealLayer => ({
  wave: ({ hz }) => {
    // 16', 5 1/3', 8', 4', 2 2/3', 2', 1 3/5', 1 1/3', 1'
    const strengths = new Map([1, 3, 2, 4, 6, 8, 10, 12, 16].map((harmonic, i) => [harmonic, bars[i] ? 10 ** ((bars[i] - 8) * 3 / 20) : 0]));
    return renderSustained(describe(k => strengths.get(k) ?? 0, () => 0.0006, 0.006), hz,
      { players: 1, vibrato: turns ? 9 : 0, rate: turns || 1, delay: 0, shimmer: turns ? 2.5 : 0, unsteady: 0.15 });
  },
  real: true, release: 0.05, semitones: -12, ...extra,
});

const BOW: SustainedOptions = { vibrato: 20, rate: 5.7, delay: 0.22, shimmer: 2.6, unsteady: 0.9 };
const REED: SustainedOptions = { vibrato: 9, rate: 5.3, delay: 0.3, shimmer: 1, unsteady: 0.5 };
const LIPS: SustainedOptions = { vibrato: 6, rate: 5.3, delay: 0.4, shimmer: 0.8, unsteady: 0.5 };
const DESK: SustainedOptions = { players: 4, apart: 6, vibrato: 15, rate: 5.8, delay: 0.1, shimmer: 2.4, unsteady: 1.4 };
const AAH: Formant[] = [[700, 0.3, 24], [1150, 0.22, 18], [2800, 0.25, 14], [3500, 0.2, 10]];
const OOH: Formant[] = [[350, 0.35, 24], [750, 0.25, 14], [2700, 0.25, 4]];

export const PIANO = (extra: Extra = {}, options: StruckOptions = {}) => struckLike('piano', { seconds: 6, strings: 0.7, spread: 0.45, ...options }, { release: 0.3, ...extra });

/** Sections change from violins to cellos on the way down, as an orchestra does */
const section = (options: SustainedOptions, extra: Extra): RealLayer => ({
  ...heldLike('violins', options, extra),
  wave: ({ hz, key, force, measurements }) =>
    renderSustained(measurements.tone(key < 52 ? 'celli' : key < 60 ? 'violas' : 'violins', key, force), hz, { ...DESK, ...options }),
});
const pizzicato: RealLayer = {
  ...struckLike('pizzicato', {}, { release: 0.4 }),
  wave: ({ hz, key, force, measurements }) => renderStruck(measurements.tone(key < 55 ? 'pizzicatoLow' : 'pizzicato', key, force), hz, { spread: 0.5, seconds: 2 }),
};

/** General MIDI programs whose sounds come from measurements */
export const REAL_TONES: Record<number, RealLayer[]> = {
  0: [PIANO()], 1: [PIANO({}, { noise: 2 })], 3: [PIANO({ cents: -7, gain: 0.7 }), PIANO({ cents: 8, gain: 0.7 })],
  9: [struckLike('glockenspiel', { seconds: 4 }, { release: 1.2 })], 11: [struckLike('vibraphone', { spread: 0.3 }, { release: 0.6, tremolo: 0.25 })],
  12: [struckLike('marimba', { spread: 0.3, seconds: 3 }, { release: 0.5 })], 13: [struckLike('xylophone', { spread: 0.2, seconds: 2 }, { release: 0.4 })],
  14: [struckLike('tubularBells', { spread: 0.3 }, { release: 1.6 })],
  16: [toneWheels([8, 6, 8, 5, 3, 3, 1, 1, 2], 0.9)], 18: [toneWheels([8, 8, 8, 6, 5, 5, 4, 4, 6], 6.6)],
  19: [heldLike('organ', { players: 1, apart: 2, unsteady: 0.5 }, { release: 0.3 })],
  21: [heldLike('accordion', { players: 1, apart: 5, unsteady: 0.8 }, { release: 0.08, semitones: -12 })],
  23: [heldLike('accordion', { players: 1, apart: 2, unsteady: 0.8 }, { release: 0.08 }, -12)],
  24: [struckLike('nylonGuitar', { seconds: 6, spread: 0.15 })], 25: [struckLike('steelGuitar', { seconds: 7, spread: 0.2 })],
  27: [struckLike('electricGuitar', { seconds: 7 })], 28: [struckLike('mutedGuitar', { seconds: 1 }, { release: 0.1 })],
  29: [struckLike('electricGuitar', { seconds: 8, drive: 2.5 }, { release: 0.12 })], 30: [struckLike('electricGuitar', { seconds: 8, drive: 12 }, { release: 0.12 })],
  32: [struckLike('acousticBass', { seconds: 4 }, { release: 0.15 })], 33: [struckLike('fingerBass', { seconds: 6 }, { release: 0.12 })], 34: [struckLike('pickBass', { seconds: 6 }, { release: 0.12 })],
  40: [heldLike('violin', BOW, { release: 0.18 })], 41: [heldLike('viola', BOW, { release: 0.2 })],
  42: [heldLike('cello', { ...BOW, vibrato: 17, rate: 5.3 }, { release: 0.22 })], 43: [heldLike('contrabass', { ...BOW, vibrato: 10, rate: 4.8 }, { release: 0.25 })],
  44: [section({}, { release: 0.3, tremolo: 0.6 })], 45: [pizzicato], 46: [struckLike('harp', { spread: 0.4 }, { release: 0.8 })],
  47: [struckLike('timpani', { spread: 0.2, seconds: 5 }, { release: 1 })],
  48: [section({}, { release: 0.35 })], 49: [section({ players: 5, apart: 8 }, { release: 0.7, attack: 0.18 })],
  52: [singers(AAH)], 53: [singers(OOH, { release: 0.3 }, 0.08)],
  56: [heldLike('trumpet', LIPS)], 57: [heldLike('trombone', LIPS)], 58: [heldLike('tuba', { ...LIPS, vibrato: 0 })], 59: [heldLike('mutedTrumpet', LIPS)],
  60: [heldLike('horn', { ...LIPS, vibrato: 0 }, { release: 0.2 })],
  61: [heldLike('trumpet', { players: 2, apart: 7, vibrato: 8 }), heldLike('trombone', { players: 1, apart: 7, vibrato: 6 }, { gain: 0.6 })],
  64: [heldLike('sopranoSax', { ...REED, vibrato: 14 })], 65: [heldLike('altoSax', { ...REED, vibrato: 14 })], 66: [heldLike('tenorSax', { ...REED, vibrato: 13 })],
  // The baritone is a larger tenor
  67: [heldLike('tenorSax', { ...REED, vibrato: 9 }, {}, 7)],
  68: [heldLike('oboe', { ...REED, vibrato: 11 })], 69: [heldLike('oboe', REED, {}, 5)], 70: [heldLike('bassoon', { ...REED, vibrato: 7 })], 71: [heldLike('clarinet', { ...REED, vibrato: 0 })],
  72: [heldLike('piccolo', { ...REED, vibrato: 9, shimmer: 1.5 })], 73: [heldLike('flute', { ...REED, vibrato: 10, shimmer: 1.8 })],
  74: [heldLike('recorder', { ...REED, vibrato: 5 })], 79: [heldLike('ocarina', { ...REED, vibrato: 6 })],
  105: [struckLike('banjo', { seconds: 3 })], 108: [struckLike('kalimba', { seconds: 2 }, { release: 0.5 })], 109: [heldLike('bagpipe', { unsteady: 0.5 })],
  110: [heldLike('violin', { ...BOW, vibrato: 10 }, { release: 0.12 })], 114: [struckLike('steelDrum', { spread: 0.3, seconds: 3 }, { release: 0.5 })],
};
