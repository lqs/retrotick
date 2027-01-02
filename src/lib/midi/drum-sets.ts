// The drum sets of GS. Every set but the one with the sound effects has the standard drums where it has none of its own
import { bellTree, cabasa, claves, guiroLong, guiroShort, peaWhistle, shaker, vibraslap } from './collisions';
import { drum, metal, played, real, roomy, tom, type Drum } from './drums';
import { applause } from './collisions';
import {
  brushSlap, brushSwirl, brushTap, castanets, claps, cuicaMute, cuicaOpen, electronicKick, electronicSnare, electronicTom, filterSnap,
  rhythmClaves, rhythmCowbell, rhythmKick, rhythmMetal, rhythmRim, rhythmSnare, rhythmTom, scratch, slap, smallBell,
} from './percussion';
import { renderStruck } from './additive';
import { EFFECTS } from './sound-effects';

type DrumSet = Record<number, Drum>;
/** Numbers of the drums that silence each other */
const HATS = 1, WHISTLES = 2, GUIROS = 3, CUICAS = 4, TRIANGLES = 5;
/** Keys of the six toms, from low to high, and where they stand */
const TOMS: [key: number, pan: number][] = [[41, -0.45], [43, -0.3], [45, -0.12], [47, 0.1], [48, 0.28], [50, 0.45]];
const toms = (make: (index: number, pan: number, key: number) => Drum): DrumSet => Object.fromEntries(TOMS.map(([key, pan], i) => [key, make(i, pan, key)]));

const STANDARD: Record<number, Drum> = {
  27: drum(1.63, 0, filterSnap), 28: drum(0.95, 0, slap),
  29: drum(0.9, 0, () => scratch(false)), 30: drum(0.9, 0, () => scratch(true)), 31: drum(0.5, 0, metal([[1800, 1], [2700, 0.5]], 0.05)),
  32: drum(0.35, 0, metal([[2500, 1]], 0.03)), 33: drum(0.46, 0, metal([[1000, 1], [2100, 0.4]], 0.04)),
  34: drum(0.6, 0, smallBell), 35: real(1.61, 0, 36, { rings: 0.5, pitch: 0.88 }), 36: real(1.74, 0, 36, { rings: 0.5 }), 37: real(0.66, 0.05, 37, { rings: 0.5 }),
  38: real(1.08, 0.05, 38, { spread: 0.3 }),
  39: drum(1.1, 0.1, claps),
  40: real(0.99, 0.05, 40, { rings: 0.6, spread: 0.3 }), 41: real(1.52, -0.45, 41, { pitch: 0.92 }), 42: real(0.33, 0.35, 42, { spread: 0.3 }, HATS),
  43: real(1.5, -0.3, 41, { pitch: 1.05 }), 44: real(0.35, 0.35, 44, { rings: 0.35, spread: 0.3 }, HATS), 45: real(1.4, -0.12, 41, { pitch: 1.22 }),
  46: real(0.72, 0.35, 46, { spread: 0.4, seconds: 3 }, HATS), 47: real(1.4, 0.1, 48, { rings: 1.7, pitch: 0.88 }), 48: real(1.4, 0.28, 48, { rings: 1.5 }),
  49: real(0.8, -0.3, 49, { spread: 0.8, seconds: 6 }), 50: real(1.16, 0.45, 48, { rings: 1.6, pitch: 1.18 }), 51: real(0.38, -0.4, 51, { rings: 0.5, spread: 0.5, seconds: 5 }),
  52: real(0.8, -0.4, 52, { rings: 0.6, spread: 0.8, seconds: 5 }), 53: real(0.5, -0.4, 53, { rings: 0.5, spread: 0.5, seconds: 5 }), 54: real(0.6, 0.1, 54, { rings: 0.45 }),
  55: real(0.5, 0.1, 55, { spread: 0.8, seconds: 3 }), 56: real(1.11, 0.2, 56, { rings: 0.5 }), 57: real(0.81, 0.35, 57, { spread: 0.8, seconds: 6, pitch: 1.07 }),
  58: played(0.7, -0.5, vibraslap), 59: real(0.34, -0.3, 59, { rings: 0.45, spread: 0.5, seconds: 5 }), 60: real(1.08, 0.45, 60), 61: real(1.3, 0.45, 61, { rings: 0.5 }), 62: real(0.91, -0.3, 62, { rings: 0.45 }),
  63: real(1.46, -0.3, 63, { rings: 0.5, pitch: 1.5 }), 64: real(1.7, -0.3, 64, { rings: 0.7, pitch: 1.3 }), 65: real(1.3, 0.3, 65, { rings: 0.6, spread: 0.2 }), 66: real(1.09, 0.3, 66, { rings: 0.5, spread: 0.2 }), 67: real(0.73, -0.4, 67),
  68: real(0.76, -0.4, 67, { pitch: 0.74 }), 69: played(0.6, -0.4, cabasa), 70: played(0.4, -0.4, shaker()), 71: played(0.95, 0.4, peaWhistle(2370, 0.17), WHISTLES),
  72: played(1.1, 0.4, peaWhistle(2000, 0.62), WHISTLES), 73: played(0.5, 0.45, guiroShort, GUIROS), 74: played(0.6, 0.45, guiroLong, GUIROS),
  75: played(0.96, 0.4, claves), 76: real(0.76, 0.4, 76, { rings: 0.3, pitch: 0.75 }), 77: real(0.77, 0.4, 76, { rings: 0.3, pitch: 0.58 }),
  78: drum(1.5, -0.3, cuicaMute, CUICAS), 79: drum(1.5, -0.3, cuicaOpen, CUICAS),
  80: real(0.42, -0.45, 80, { rings: 0.2 }, TRIANGLES), 81: real(0.48, -0.45, 81, { rings: 1.4, spread: 0.3, seconds: 5 }, TRIANGLES), 82: played(0.5, 0.2, shaker(1.3)),
  83: real(0.84, 0.2, 83, { spread: 0.5 }), 84: played(0.28, 0.2, bellTree), 85: drum(0.45, 0.3, castanets),
  86: drum(1.2, 0.3, tom(105, 0.12)), 87: drum(2.09, 0.3, tom(98, 0.9)), 88: drum(0.7, 0, () => applause(3, 45)),
};

const ROOM: DrumSet = { ...toms((_, __, key) => roomy(STANDARD[key], 1, 0.35, 0.5)), 38: roomy(STANDARD[38], 1.1, 0.25, 0.3), 40: roomy(STANDARD[40], 1, 0.25, 0.3) };
const POWER: DrumSet = {
  ...toms((_, __, key) => roomy(STANDARD[key], 1.05, 0.45, 0.8)), 36: roomy(STANDARD[36], 1.5, 0.25, 0.6), 38: roomy(STANDARD[38], 1.35, 0.4, 0.9), 40: roomy(STANDARD[40], 1.2, 0.4, 0.8),
};
const ELECTRONIC_PITCHES = [96, 108, 130, 150, 174, 210];
const ELECTRONIC: DrumSet = {
  36: drum(2, 0, electronicKick), 38: drum(1.3, 0, electronicSnare), 40: roomy(STANDARD[40], 1.2, 0.35, 0.8), ...toms((i, pan) => drum(1.5, pan, electronicTom(ELECTRONIC_PITCHES[i]))),
};
const RHYTHM_PITCHES = [100, 114, 134, 167, 201, 257];
/** An analogue rhythm machine */
const RHYTHM: DrumSet = {
  35: drum(1.9, 0, rhythmKick), 36: drum(1.9, 0, rhythmKick), 37: drum(0.75, 0.05, rhythmRim), 38: drum(1.1, 0, rhythmSnare), ...toms((i, pan) => drum(1.5, pan, rhythmTom(RHYTHM_PITCHES[i]))),
  42: drum(0.6, 0.2, rhythmMetal(0.07, 7500), HATS), 44: drum(0.6, 0.2, rhythmMetal(0.09, 7500), HATS), 46: drum(0.85, 0.2, rhythmMetal(0.45, 7000), HATS), 49: drum(1, 0.1, rhythmMetal(1.6, 4500)),
  56: drum(1.1, 0.2, rhythmCowbell), 62: drum(1.1, -0.3, rhythmTom(421, 0.22)), 63: drum(1.3, -0.3, rhythmTom(265, 0.28)), 64: drum(1.4, -0.3, rhythmTom(187, 0.32)),
  70: drum(0.55, -0.4, rhythmMetal(0.04, 9000)), 75: drum(0.7, 0.4, rhythmClaves),
};
/** Smaller drums that are struck more softly */
const JAZZ: DrumSet = { 35: real(1.5, 0, 36), 36: real(1.5, 0, 36, { pitch: 1.15 }), 38: real(0.95, 0.05, 38, { pitch: 1.08, spread: 0.3 }) };
const BRUSH: DrumSet = { ...JAZZ, 38: drum(0.9, 0.05, brushTap), 39: drum(0.9, 0.05, brushSlap), 40: drum(0.6, 0.05, brushSwirl) };

const TIMPANI = Array.from({ length: 13 }, (_, i) => 41 + i);
const timpani = (key: number): Drum => ({
  gain: 1.05, pan: -0.1, real: true, wave: (force, models) => ({ ...renderStruck(models.tone('timpani', key, force), 440 * 2 ** ((key - 69) / 12), { spread: 0.2, seconds: 3.5 }), hz: 0 }),
});
const ORCHESTRA: DrumSet = {
  27: STANDARD[42], 28: STANDARD[44], 29: STANDARD[46], 30: STANDARD[51], 35: real(1.9, 0, 'concertBass', { seconds: 3 }), 36: real(1.9, 0, 'bigDrum', { seconds: 3 }),
  38: real(1.1, 0, 'concertSnare'), 39: STANDARD[85], 40: real(1.1, 0, 'concertSnare', { pitch: 1.06 }), ...Object.fromEntries(TIMPANI.map(key => [key, timpani(key)])),
  57: real(0.9, 0.1, 'clash', { spread: 0.8, seconds: 6, pitch: 0.92 }), 59: real(0.9, -0.1, 'clash', { spread: 0.8, seconds: 6 }),
};

/** The first sounds of this set are those below the standard drums */
const SFX: DrumSet = {
  ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [39 + i, STANDARD[27 + i]])), ...Object.fromEntries(Object.entries(EFFECTS).map(([key, [gain, wave]]) => [key, drum(gain, 0, wave)])),
  58: STANDARD[88], 61: drum(0.9, 0, () => scratch(true)),
};
/** The set of the synthesizers before GS has the sound effects above its drums */
const FIRST_EFFECT = 52, EFFECTS_FROM = 76;
const EARLY: DrumSet = Object.fromEntries(Object.entries(SFX).filter(([key]) => +key >= FIRST_EFFECT).map(([key, sound]) => [+key + EFFECTS_FROM - FIRST_EFFECT, sound]));

const SFX_PROGRAM = 56, RHYTHM_PROGRAM = 25, EARLY_PROGRAM = 127;
const SETS: Record<number, DrumSet> = { 8: ROOM, 16: POWER, 24: ELECTRONIC, [RHYTHM_PROGRAM]: RHYTHM, 32: JAZZ, 40: BRUSH, 48: ORCHESTRA, [SFX_PROGRAM]: SFX, [EARLY_PROGRAM]: EARLY };

/** The drum on a key. Programs without a set of their own have that of the group of eight they belong to */
export function findDrum(program: number, key: number): Drum | undefined {
  const set = SETS[program] ?? SETS[program & ~7];
  return set === SFX ? set[key] : set?.[key] ?? STANDARD[key];
}
