// The instruments of General MIDI that are not synthesizers, each from the model of how it vibrates.
import { describe, renderStruck, renderSustained, type StruckOptions, type SustainedOptions } from './additive';
import { barLike, CELESTA, MUSIC_BOX } from './bars';
import { applauding, BREATH, effect, repeated, reverseCymbal, sound, warble } from './effect-tones';
import { phasePiano, tinePiano } from './electric-keys';
import type { RealLayer, Tone } from './layer';
import type { Changes, Model } from './models';
import { electronicTom } from './percussion';
import { BAMBOO, blow, BOTTLE, LIPS as WHISTLING, PAN_PIPE, type Pipe } from './pipes';
import { sitar } from './sitar';
import { AAH, OOH, singers } from './voices';

type Extra = Partial<Omit<RealLayer, 'wave' | 'real'>>;

/** An instrument that is struck or plucked */
export const struckLike = (name: string, options: StruckOptions = {}, extra: Extra = {}, changes: Changes = {}): RealLayer => ({
  wave: ({ hz, key, force, models }) => renderStruck(models.tone(name, key, force, changes), hz, options), real: true, release: 0.25, ...extra,
});

/** A drum or bell that is played on all keys. `natural`: the key on which it sounds as it is */
export const drumLike = (name: string, natural: number, options: StruckOptions = {}, extra: Extra = {}): RealLayer => ({
  wave: ({ hz, key, force, models }) => ({ ...renderStruck(models.drum(name, force), 2 ** ((key - natural) / 12), options), hz }), real: true, release: 0.8, ...extra,
});

/** An instrument that sounds as long as its key is held. `like`: semitones to a larger or smaller member of its family */
export const heldLike = (name: string, options: SustainedOptions = {}, extra: Extra = {}, like = 0, changes: Changes = {}): RealLayer => ({
  wave: ({ hz, key, force, models }) => renderSustained(models.tone(name, key + like, force, changes), hz, options), real: true, release: 0.12, ...extra,
});

export const pipe = (body: Pipe, extra: Extra = {}): RealLayer => ({ wave: ({ hz, force }) => blow(body, hz, force), real: true, release: 0.1, legato: true, ...extra });

/** Tone wheels: harmonics that hardly change, and a loudspeaker that turns. Bars: 16', 5 1/3', 8', 4', 2 2/3', 2', 1 3/5', 1 1/3', 1' */
export const toneWheels = (bars: number[], turns: number, extra: Extra = {}): RealLayer => ({
  wave: ({ hz }) => {
    const strengths = new Map([1, 3, 2, 4, 6, 8, 10, 12, 16].map((harmonic, i) => [harmonic, bars[i] ? 10 ** ((bars[i] - 8) * 3 / 20) : 0]));
    return renderSustained(describe(k => strengths.get(k) ?? 0, () => 0.0006, 0.006), hz,
      { players: 1, vibrato: turns ? 9 : 0, rate: turns || 1, delay: 0, shimmer: turns ? 2.5 : 0, unsteady: 0.15 });
  },
  real: true, release: 0.05, semitones: -12, ...extra,
});
/** The third harmonic, which dies away at once, over three bars */
export const percussiveOrgan = (turns: number, extra: Extra = {}): RealLayer[] =>
  [toneWheels([8, 8, 8, 0, 0, 0, 0, 0, 0], turns, extra), toneWheels([0, 0, 0, 0, 8, 0, 0, 0, 0], 0, { ...extra, decay: 0.45, sustain: 0, gain: (extra.gain ?? 1) * 0.45 })];

export const BOW: SustainedOptions = { vibrato: 20, rate: 5.7, delay: 0.22, shimmer: 2.6, unsteady: 0.9, scoop: 12 };
export const REED: SustainedOptions = { vibrato: 9, rate: 5.3, delay: 0.3, shimmer: 1, unsteady: 0.5, scoop: 10 };
export const LIPS: SustainedOptions = { vibrato: 6, rate: 5.3, delay: 0.4, shimmer: 0.8, unsteady: 0.5, scoop: 18 };
const DESK: SustainedOptions = { players: 4, apart: 6, vibrato: 15, rate: 5.8, delay: 0.1, shimmer: 2.4, unsteady: 1.4 };
const SOLO: Extra = { legato: true };

export const PIANO = (extra: Extra = {}, options: StruckOptions = {}, changes: Changes = {}) =>
  struckLike('piano', { seconds: 6, strings: 0.7, spread: 0.45, ...options }, { release: 0.3, ...extra }, changes);
/** Strings of a grand without a soundboard: pickups under the bridge take them up, and nothing colours them */
const NO_BODY: Changes = { g0: 0, g1: 0, g2: 0, g3: 0, g4: 0 };
/** Short strings that rubber hammers press against an anvil, next to a pickup; yarn silences them as soon as the key is up */
export const CLAVINET = (extra: Extra = {}) =>
  struckLike('electricGuitar', { seconds: 4, rings: 1.8 }, { release: 0.05, ...extra }, { ...NO_BODY, at: 0.07, atSlope: 0.15, slope: 0.55, soft: 2600, loud: 7500, rings: 3.2, second: -24, hit: 4, hitMs: 12 });
export const TINES = (extra: Extra = {}): RealLayer => ({ wave: ({ hz, force }) => tinePiano(hz, force), real: true, release: 0.25, tremolo: 0.12, ...extra });
export const PHASES = (tine = 1, extra: Extra = {}): RealLayer => ({ wave: ({ hz, force }) => phasePiano(hz, force, tine), real: true, release: 0.3, ...extra });

/** Sections change from violins to cellos on the way down, as an orchestra does */
export const section = (options: SustainedOptions, extra: Extra): RealLayer => ({
  ...heldLike('violins', options, extra),
  wave: ({ hz, key, force, models }) =>
    renderSustained(models.tone(key < 52 ? 'celli' : key < 60 ? 'violas' : 'violins', key, force), hz, { ...DESK, ...options }),
});
const pizzicato: RealLayer = {
  ...struckLike('pizzicato', {}, { release: 0.4 }),
  wave: ({ hz, key, force, models }) => renderStruck(models.tone(key < 55 ? 'pizzicatoLow' : 'pizzicato', key, force), hz, { spread: 0.5, seconds: 2 }),
};
/** A finger that touches the string in the middle: the odd harmonics cannot swing, and it sounds an octave higher */
const touched = (model: Model): Model => ({ ...model, stiffness: model.stiffness * 4, partial: k => model.partial(2 * k) });
const harmonics: RealLayer = {
  ...struckLike('steelGuitar', {}, { release: 0.4 }),
  wave: ({ hz, key, force, models }) => renderStruck(touched(models.tone('steelGuitar', key - 12, force, { slope: 1.3, rings: 9 })), hz, { seconds: 6, spread: 0.2 }),
};

const buzzing: RealLayer = {
  ...struckLike('zither', {}, { release: 0.5 }),
  wave: ({ hz, key, force, models }) => sitar(hz, renderStruck(models.tone('zither', key, force), hz, { seconds: 5 })),
};

const AT_ONCE: Extra = { decay: 0.32, sustain: 0, release: 0.3 };

export const REAL_TONES: Record<number, Tone> = {
  // Pianos
  0: [PIANO()], 1: [PIANO({}, { noise: 2 }, { slope: 0.75, soft: 3000, loud: 9000 })], 2: [PIANO({}, { strings: 0.5, spread: 0.2 }, { ...NO_BODY, second: -18 })],
  3: [PIANO({ cents: -7, gain: 0.7 }), PIANO({ cents: 8, gain: 0.7 })], 4: [TINES()], 5: [PHASES()],
  6: [struckLike('harpsichord', { seconds: 6, spread: 0.25 }, { release: 0.12 })], 7: [CLAVINET()],
  // Bars and bells
  8: [barLike(CELESTA, { spread: 0.2 }, { release: 0.5 })], 9: [struckLike('glockenspiel', { seconds: 4 }, { release: 1.2 })], 10: [barLike(MUSIC_BOX, { spread: 0.25 }, { release: 1.2 })],
  11: [struckLike('vibraphone', { spread: 0.3 }, { release: 0.6, tremolo: 0.25 })], 12: [struckLike('marimba', { spread: 0.3, seconds: 3, rings: 1.8 }, { release: 0.5 })],
  13: [struckLike('xylophone', { spread: 0.2, seconds: 2 }, { release: 0.4 })], 14: [struckLike('tubularBells', { spread: 0.3 }, { release: 1.6 })],
  15: [struckLike('psaltery', { seconds: 4, strings: 5, spread: 0.35 }, { release: 0.8 })],
  // Organs
  16: [toneWheels([8, 6, 8, 5, 3, 3, 1, 1, 2], 0.9)], 17: percussiveOrgan(0.9), 18: [toneWheels([8, 8, 8, 6, 5, 5, 4, 4, 6], 6.6)],
  19: [heldLike('organ', { players: 1, apart: 2, unsteady: 0.5 }, { release: 0.3 })], 20: [heldLike('accordion', { players: 1, apart: 3, unsteady: 0.6 }, { release: 0.15, attack: 0.06 })],
  21: [heldLike('accordion', { players: 1, apart: 5, unsteady: 0.8 }, { release: 0.08, semitones: -12 })],
  22: [heldLike('harmonica', { vibrato: 9, rate: 5.2, delay: 0.25, shimmer: 2, unsteady: 0.8, scoop: 25 }, SOLO)], 23: [heldLike('accordion', { players: 1, apart: 2, unsteady: 0.8 }, { release: 0.08 }, -12)],
  // Guitars
  24: [struckLike('nylonGuitar', { seconds: 6, spread: 0.15, strings: 0.4, glide: 4 })], 25: [struckLike('steelGuitar', { seconds: 7, spread: 0.2, strings: 0.5, glide: 6 })],
  26: [struckLike('jazzGuitar', { seconds: 6, strings: 0.4, glide: 4 }, { release: 0.15 })], 27: [struckLike('electricGuitar', { seconds: 7, strings: 0.4, glide: 7 })],
  28: [struckLike('mutedGuitar', { seconds: 1.6, rings: 2.2, glide: 8 }, { release: 0.1 })], 29: [struckLike('electricGuitar', { seconds: 8, drive: 2.5, glide: 7 }, { release: 0.12 })],
  30: [struckLike('electricGuitar', { seconds: 8, drive: 12, glide: 7 }, { release: 0.12, vibrato: 5 })], 31: [harmonics],
  // Basses
  32: [struckLike('acousticBass', { seconds: 5, rings: 3, glide: 8 }, { release: 0.15 })], 33: [struckLike('fingerBass', { seconds: 6, glide: 6 }, { release: 0.12 })], 34: [struckLike('pickBass', { seconds: 6, glide: 8 }, { release: 0.12 })],
  35: [struckLike('fretless', { seconds: 6, rings: 1.8, glide: -14 }, { release: 0.15, vibrato: 12 })], 36: [struckLike('slapBass', { seconds: 6, rings: 2.4, glide: 12 }, { release: 0.1 })],
  // Torn with a finger, the string snaps back against the frets
  37: [struckLike('slapBass', { seconds: 5, rings: 2.2, glide: 18, noise: 4 }, { release: 0.1 }, { slope: 0.3, soft: 1800, loud: 5200, hit: 8, hitMs: 25, g0: 0 })],
  // Strings
  40: [heldLike('violin', BOW, { release: 0.18, ...SOLO })], 41: [heldLike('viola', BOW, { release: 0.2, ...SOLO })],
  42: [heldLike('cello', { ...BOW, vibrato: 17, rate: 5.3 }, { release: 0.22, ...SOLO })], 43: [heldLike('contrabass', { ...BOW, vibrato: 10, rate: 4.8 }, { release: 0.25, ...SOLO })],
  44: [section({}, { release: 0.3, tremolo: 0.6 })], 45: [pizzicato], 46: [struckLike('harp', { spread: 0.4 }, { release: 0.8 })], 47: [struckLike('timpani', { spread: 0.2, seconds: 5 }, { release: 1 })],
  48: [section({}, { release: 0.35 })], 49: [section({ players: 5, apart: 8 }, { release: 0.7, attack: 0.42 })], 52: [singers(AAH)], 53: [singers(OOH, { release: 0.3 }, { attack: 0.07 })],
  55: [
    section({ players: 3 }, AT_ONCE), heldLike('trumpet', { players: 2, apart: 7 }, { ...AT_ONCE, gain: 0.7 }), heldLike('trombone', { players: 1, apart: 7 }, { ...AT_ONCE, gain: 0.7, semitones: -12 }),
    struckLike('timpani', { spread: 0.2, seconds: 1.5 }, { gain: 0.6, semitones: -24, release: 0.6 }), drumLike('concertBass', 60, { seconds: 1.5 }, { gain: 0.5 }),
  ],
  // Brass
  56: [heldLike('trumpet', LIPS, SOLO)], 57: [heldLike('trombone', LIPS, SOLO)], 58: [heldLike('tuba', { ...LIPS, vibrato: 0 }, SOLO)], 59: [heldLike('mutedTrumpet', LIPS, SOLO)],
  60: [heldLike('horn', { ...LIPS, players: 1, apart: 4, vibrato: 0 }, { release: 0.2 })],
  61: [heldLike('trumpet', { players: 2, apart: 7, vibrato: 8 }), heldLike('trombone', { players: 1, apart: 7, vibrato: 6 }, { gain: 0.6 })],
  // Reeds; the baritone is a larger tenor, and the English horn a larger oboe
  64: [heldLike('sopranoSax', { ...REED, vibrato: 14 }, SOLO)], 65: [heldLike('altoSax', { ...REED, vibrato: 14 }, SOLO)], 66: [heldLike('tenorSax', { ...REED, vibrato: 13 }, SOLO)],
  67: [heldLike('tenorSax', { ...REED, vibrato: 9 }, SOLO, 7, { size: 1.4 })], 68: [heldLike('oboe', { ...REED, vibrato: 11 }, SOLO)], 69: [heldLike('oboe', REED, SOLO, 5, { size: 1.3 })],
  70: [heldLike('bassoon', { ...REED, vibrato: 7 }, SOLO)], 71: [heldLike('clarinet', { ...REED, vibrato: 0 }, SOLO)],
  // Pipes
  72: [heldLike('piccolo', { ...REED, vibrato: 9, shimmer: 1.5 }, SOLO)], 73: [heldLike('flute', { ...REED, vibrato: 10, shimmer: 1.8 }, SOLO)], 74: [heldLike('recorder', { ...REED, vibrato: 5 }, SOLO)],
  75: [pipe(PAN_PIPE, { vibrato: 6 })], 76: [pipe(BOTTLE)], 77: [pipe(BAMBOO, { vibrato: 24 })], 78: [pipe(WHISTLING, { vibrato: 18 })], 79: [heldLike('ocarina', { ...REED, vibrato: 6 }, SOLO)],
  // Instruments of other traditions. A shamisen has a skin as a banjo does, a sitar a bridge that buzzes
  104: [buzzing],
  105: [struckLike('banjo', { seconds: 3, rings: 2.5, glide: 6 })], 106: [struckLike('banjo', { seconds: 2, rings: 1.8, noise: 4, glide: 20 }, { release: 0.15 })], 107: [struckLike('zither', { seconds: 6, spread: 0.25, glide: 10 }, { release: 0.6 })],
  108: [struckLike('kalimba', { seconds: 2 }, { release: 0.5 })], 109: [heldLike('bagpipe', { unsteady: 0.5 })], 110: [heldLike('violin', { ...BOW, vibrato: 10 }, { release: 0.12, ...SOLO })],
  111: [heldLike('bagpipe', { vibrato: 22, rate: 5.4, delay: 0.2, shimmer: 2, unsteady: 0.8 }, { release: 0.08, ...SOLO })],
  // Percussion: the big drum has a skin, and a stick on a smaller one
  112: [drumLike('handBell', 65, { seconds: 4, spread: 0.3 }, { release: 1.2 })], 113: [drumLike('67', 78, { seconds: 1.5 })], 114: [struckLike('steelDrum', { spread: 0.3, seconds: 3 }, { release: 0.5 })],
  115: [drumLike('76', 77, { seconds: 0.6 })], 116: [drumLike('concertBass', 60, { seconds: 3, spread: 0.2 }), drumLike('frameDrum', 62, { seconds: 1.5 }, { gain: 0.7 })], 117: [drumLike('malletTom', 54, { seconds: 2 })],
  118: [{ wave: (hz: number) => ({ ...electronicTom(hz * 0.42)(), hz }), release: 0.5 }], 119: [reverseCymbal],
  // Sound effects
  120: [effect(47)], 121: [sound(BREATH)], 122: [repeated(82, { release: 1.2 })], 123: [repeated(78)], 124: [sound(warble, { release: 0.1 })], 125: [effect(70, [1, 2.9, 0.3])], 126: [sound(applauding, { attack: 0.25, release: 1 })], 127: [effect(72)],
};
