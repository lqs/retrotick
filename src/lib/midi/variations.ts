// The variations of GS, which a song chooses with the bank before the program: other instruments of the same family.
import { barLike, CARILLON, CHURCH_BELL } from './bars';
import { effect, repeated, sound, telephone } from './effect-tones';
import { reedPiano, tinePiano } from './electric-keys';
import { detuned, type Layer, type RealLayer, type Tone } from './layer';
import { describe, renderSustained } from './additive';
import { castanets, rhythmTom, scratch } from './percussion';
import { BOW, drumLike, heldLike, LIPS, percussiveOrgan, PHASES, PIANO, section, struckLike, TINES, toneWheels } from './real-tones';
import { bar, pad, saw, square, SYNTH_BRASS } from './tones';
import { OPEN, singers } from './voices';
import { sustained } from './waves';

const real = (layer: Omit<RealLayer, 'real'>): RealLayer => ({ ...layer, real: true });
/** What falls back on the strings when a key or finger is lifted */
const lifted = (name: string, gain: number): RealLayer => struckLike(name, { seconds: 0.1, noise: 8 }, { atRelease: true, gain, release: 0.08 }, { at: 0.5, slope: 1.6 });
/** The string that an amplifier keeps swinging: it goes over into a higher harmonic */
const feedback = (semitones: number, gain: number, delay: number): RealLayer => real({
  wave: ({ hz }) => renderSustained(describe(k => [1, 0.35, 0.22, 0.1, 0.06][k - 1] ?? 0, () => 0.002, 0.3), hz, { vibrato: 16, rate: 5.2, delay: 0.4, shimmer: 1.5, unsteady: 1.2 }),
  semitones, gain, delay, attack: 0.7, release: 0.2,
});
const SINE = (extra: Partial<Layer> = {}): Layer => ({ wave: hz => sustained({ harmonics: [1], cents: 0.5 }, hz), attack: 0.006, release: 0.1, ...extra });
const WIDE = { spread: 0.9 };

export const VARIATIONS: Record<number, Record<number, Tone>> = {
  // Pianos: wide, and dark
  0: { 8: [PIANO({}, WIDE)], 16: [PIANO({}, {}, { soft: 1100, loud: 3600 })] },
  1: { 8: [PIANO({}, { ...WIDE, noise: 2 }, { slope: 0.75, soft: 3000, loud: 9000 })] },
  2: { 8: [PIANO({}, { strings: 0.9, ...WIDE }, { g0: 0, g1: 0, g2: 0, g3: 0, g4: 0, second: -18 })] },
  3: { 8: [PIANO({ cents: -9, gain: 0.7, pan: -0.4 }, WIDE), PIANO({ cents: 10, gain: 0.7, pan: 0.4 }, WIDE)] },
  4: { 8: detuned(TINES({ tremolo: 0 }), 7), 16: [real({ wave: ({ hz, force }) => tinePiano(hz, Math.min(1, force * 1.35)), release: 0.25, tremolo: 0.3 })], 24: [real({ wave: ({ hz, force }) => reedPiano(hz, force), release: 0.15, tremolo: 0.3 })] },
  5: { 8: detuned(PHASES(), 8), 16: [PHASES(2)] },
  6: {
    8: [struckLike('harpsichord', { seconds: 6, spread: 0.25 }, { release: 0.12 }), struckLike('harpsichord', { seconds: 5, spread: 0.25 }, { release: 0.12, semitones: 12, gain: 0.5, cents: 2 })],
    16: [struckLike('harpsichord', { seconds: 6, ...WIDE }, { release: 0.12 })], 24: [struckLike('harpsichord', { seconds: 6, spread: 0.25 }, { release: 0.12 }), lifted('harpsichord', 0.3)],
  },
  // Bars and bells
  11: { 8: [struckLike('vibraphone', WIDE, { release: 0.6, tremolo: 0.25 })] }, 12: { 8: [struckLike('marimba', { ...WIDE, seconds: 3 }, { release: 0.5 })] },
  14: { 8: [barLike(CHURCH_BELL, { seconds: 9, spread: 0.4 }, { release: 3 })], 9: [barLike(CARILLON, { seconds: 7, spread: 0.4 }, { release: 2 })] },
  // Organs
  16: { 8: detuned(toneWheels([8, 6, 8, 5, 3, 3, 1, 1, 2], 0), 6), 16: [toneWheels([0, 0, 8, 7, 0, 6, 0, 0, 5], 6.2)], 32: [toneWheels([8, 8, 8, 8, 0, 0, 0, 0, 0], 6.6)] },
  17: { 8: detuned(toneWheels([8, 8, 8, 0, 0, 0, 0, 0, 0], 0), 6).concat(percussiveOrgan(0, { gain: 0.5 })), 32: [toneWheels([8, 5, 8, 0, 0, 0, 0, 3, 6], 6.6)] },
  19: {
    8: [heldLike('organ', { players: 1, apart: 3, unsteady: 0.5 }, { release: 0.3 }), heldLike('organ', { players: 1, apart: 3 }, { release: 0.3, semitones: 12, gain: 0.5 })],
    16: [-12, 0, 12, 19].map((semitones, i) => heldLike('organ', { players: 1, apart: 4 }, { release: 0.45, semitones, gain: [0.7, 0.8, 0.5, 0.3][i] })),
  },
  // Three reeds for each note, of which two are a little sharp and flat
  21: { 8: [0, 13, -11].map(cents => heldLike('accordion', { players: 1, apart: 2, unsteady: 0.8 }, { release: 0.08, semitones: -12, cents, gain: 0.6 })) },
  // Guitars
  24: {
    8: [struckLike('ukulele', { seconds: 3, spread: 0.15, glide: 5 })], 16: [struckLike('nylonGuitar', { seconds: 6, spread: 0.15, strings: 0.4, glide: 4 }), lifted('nylonGuitar', 0.25)],
    32: [struckLike('nylonGuitar', { seconds: 6, spread: 0.25, strings: 0.4, glide: 4 }, {}, { at: 0.12, slope: 0.95, soft: 1500 })],
  },
  25: {
    // The lower courses have a second string an octave higher
    8: [
      struckLike('steelGuitar', { seconds: 7, spread: 0.2, strings: 3, glide: 6 }, { pan: -0.15 }),
      real({ ...struckLike('steelGuitar', {}, { pan: 0.15, gain: 0.6, cents: 4, delay: 0.012 }), wave: demand => {
        const octave = demand.key < 57 ? 12 : 0, { wave } = struckLike('steelGuitar', { seconds: 6, strings: 2, glide: 6 }, {}, { at: 0.16 });
        return { ...wave({ ...demand, key: demand.key + octave, hz: demand.hz * 2 ** (octave / 12) }), hz: demand.hz };
      } }),
    ],
    16: [struckLike('steelGuitar', { seconds: 2.5, spread: 0.2, strings: 5, glide: 10, noise: 3 }, { release: 0.2 }, { size: 0.45, rings: 2.6, at: 0.13, atSlope: 0, slope: 0.6 })],
  },
  // A bar of steel slides on the strings, and comes from below
  26: { 8: [struckLike('jazzGuitar', { seconds: 7, strings: 0.5, glide: -70 }, { vibrato: 18, release: 0.3 }, { slope: 1, rings: 14 })] },
  27: { 8: detuned(struckLike('electricGuitar', { seconds: 7, glide: 7 }), 7, 0.6) },
  28: { 8: [struckLike('mutedGuitar', { seconds: 0.5, glide: 10, noise: 3 }, { release: 0.06 }, { slope: 0.6, soft: 3000, loud: 9000 })], 16: [struckLike('electricGuitar', { seconds: 0.6, glide: 10, noise: 4 }, { release: 0.06 }, { rings: 0.45, slope: 0.6, at: 0.1 })] },
  30: { 8: [struckLike('electricGuitar', { seconds: 8, drive: 14, glide: 7 }, { release: 0.15 }), feedback(12, 0.45, 0.5)] },
  31: { 8: [feedback(0, 1, 0), feedback(12, 0.5, 0.6), feedback(19, 0.25, 1.1)].map((layer, i) => (i ? layer : { ...layer, attack: 0.12 })) },
  // Synthesizer basses
  38: { 1: [saw({ cutoff: 900, opens: -2.6, opening: 0.12, decay: 0.7, sustain: 0.35 }), square({ semitones: -12, cutoff: 700, gain: 0.5, decay: 0.7, sustain: 0.35 })], 8: detuned(saw({ cutoff: 1100, opens: -2.2, opening: 0.25, decay: 1, sustain: 0.55 }, 4), 5, 0.1) },
  39: { 8: [square({ cutoff: 600, opens: -2.4, opening: 0.07, decay: 0.5, sustain: 0.5 }), SINE({ semitones: -12, gain: 0.5 })], 16: [SINE({ decay: 0.9, sustain: 0.4 }), square({ cutoff: 380, opens: 1.6, opening: 0.09, gain: 0.7, decay: 0.8, sustain: 0.3 })] },
  // Strings, voices and brass
  40: { 8: [heldLike('violin', { ...BOW, vibrato: 24, delay: 0.35 }, { release: 0.3, attack: 0.22 })] },
  48: { 8: [section({}, { release: 0.35 }), heldLike('horn', { players: 2, apart: 6, vibrato: 0 }, { gain: 0.45, release: 0.25 }), heldLike('trumpet', { players: 1, apart: 6 }, { gain: 0.25, release: 0.2, attack: 0.03 })] },
  50: { 8: [...detuned(saw({ attack: 0.14, release: 0.6, cutoff: 3600, opens: 1, opening: 0.3 }, 16), 12), saw({ semitones: 12, gain: 0.25, attack: 0.2, release: 0.6 }, 12)] },
  52: { 32: [singers(OPEN, {}, { attack: 0.08, breath: 0.03 })] },
  57: { 1: [heldLike('trombone', { ...LIPS, vibrato: 10 }, { legato: true }, 0, { slope: 0.4, size: 1.12 })] },
  60: { 1: [heldLike('horn', { ...LIPS, vibrato: 4 }, { release: 0.2, legato: true }, 0, { soft: 700 })] },
  61: { 8: [heldLike('trumpet', { players: 3, apart: 9, vibrato: 8 }), heldLike('trombone', { players: 2, apart: 9, vibrato: 6 }, { gain: 0.7, semitones: -12 }), heldLike('tenorSax', { players: 1, apart: 9 }, { gain: 0.35 })] },
  62: { 8: [...detuned(saw({ ...SYNTH_BRASS, cutoff: 6000, opens: 3, opening: 0.06 }, 6), 10), saw({ ...SYNTH_BRASS, semitones: 12, gain: 0.3 }, 4)], 16: detuned(saw({ attack: 0.03, cutoff: 3000, opens: 2, opening: 0.2, release: 0.25, vibrato: 4 }, 6), 8) },
  63: { 8: [...detuned(saw({ ...SYNTH_BRASS, attack: 0.04, cutoff: 3800, opens: 1.8 }, 7), 9), square({ semitones: -12, gain: 0.35, attack: 0.04, cutoff: 1500 })], 16: detuned(saw({ attack: 0.07, cutoff: 2000, opens: 1.6, opening: 0.3, release: 0.35 }, 8), 7) },
  // Synthesizer leads
  80: { 1: [square({ vibrato: 6 })], 8: [SINE({ vibrato: 7 })] },
  81: { 1: [saw({ vibrato: 6 })], 8: [saw({ cutoff: 3600, opens: 1.5, opening: 0.05, vibrato: 9 }, 4), saw({ cents: 9, semitones: 12, gain: 0.4, vibrato: 9 }, 4)] },
  103: { 1: [{ wave: bar([[1, 1, 3], [2, 0.5, 2.2], [3.01, 0.35, 1.6], [5.02, 0.2, 1], [8.1, 0.12, 0.6]], { unison: 10 }), release: 1 }, pad({ slope: 1, cents: 26 }, { gain: 0.5, opens: 2, opening: 0.8, cutoff: 5000 })] },
  107: { 8: [struckLike('zither', { seconds: 3.5, strings: 4, noise: 4, glide: 12 }, { release: 0.3 }, { at: 0.07, atSlope: 0.3, slope: 0.1, soft: 3800, loud: 6500 })] },
  // Percussion
  115: { 8: [sound(castanets, { release: 0.1 })] }, 116: { 8: [drumLike('concertBass', 60, { seconds: 4, spread: 0.3 })] }, 117: { 8: [drumLike('41', 52, { seconds: 2, spread: 0.2 })] },
  118: { 8: [{ wave: (hz: number) => ({ ...rhythmTom(hz * 0.5, 0.7)(), hz }), release: 0.5 }] },
  // Sound effects
  120: { 1: [effect(48)], 2: [effect(50)] }, 121: { 1: [effect(51)] },
  122: { 1: [effect(79, [0.5, 3.2, 0.25])], 2: [effect(80, undefined, { release: 1.5 })], 3: [effect(81, [0.9, 4.3, 0.6])], 4: [effect(83, [0.6, 3.3, 0.3])], 5: [effect(84, [0.5, 2.3, 0.15])] },
  123: { 1: [effect(76)], 2: [repeated(77)], 3: [effect(78, undefined, { cents: 500 })] },
  124: { 1: [telephone], 2: [effect(59)], 3: [effect(60)], 4: [sound(() => scratch(false))], 5: [effect(62, undefined, { release: 1 })] },
  125: {
    1: [effect(63, [0.6, 1.9, 0.3])], 2: [effect(64)], 3: [effect(65)], 4: [effect(66)], 5: [effect(67, [0.5, 3.5, 0.02])], 6: [effect(68, [1, 3, 0.1])], 7: [effect(69)], 8: [effect(71, [1, 3, 0.4])],
    9: [{ wave: () => ({ ...sustained({ harmonics: [], breath: 1 }, 262), hz: 262 }), cutoff: 18000, release: 0.1 }],
  },
  126: { 1: [effect(52)], 2: [effect(53)], 3: [effect(54)], 4: [repeated(55)], 5: [repeated(56)] },
  127: { 1: [effect(73, [0.2, 1.1, 0.02])], 2: [effect(74)], 3: [effect(75, undefined, { release: 1.5 })] },
};
