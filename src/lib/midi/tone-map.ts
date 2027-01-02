// Which instrument a program number means. A tone is named by one number: the program, and 128 for every step of the variation.
import type { Tone } from './layer';
import { REAL_TONES } from './real-tones';
import { SYNTHETIC } from './tones';
import { VARIATIONS } from './variations';

export const PROGRAMS = 128;
export const toneId = (program: number, variation: number): number => program + PROGRAMS * variation;

export const TONES: Record<number, Tone> = { ...SYNTHETIC, ...REAL_TONES };
for (const [program, variations] of Object.entries(VARIATIONS)) for (const [variation, tone] of Object.entries(variations)) TONES[toneId(+program, +variation)] = tone;

/** From here on the banks are not variations of GS, but sets of other synthesizers */
const OTHER_BANKS = 64, FAMILY = 8;

/** The tone of a bank. Where it has none, the one at the head of its group of eight is used, then that of the group before, down to the tone of General MIDI */
export function findTone(program: number, bank: number): number {
  if (bank >= OTHER_BANKS) return program;
  for (let variation = bank; variation > 0; variation = Math.floor((variation - 1) / FAMILY) * FAMILY) if (TONES[toneId(program, variation)]) return toneId(program, variation);
  return program;
}

/** Changes in dB that make the instruments equally loud, by tone */
export const LEVELS: Record<number, number> = {
  0: -2, 1: -2, 2: -2, 3: -2, 4: 1, 5: -2, 6: -2, 7: 1, 8: -1, 9: 1, 10: -1, 11: -2, 12: -2, 13: -2, 14: -4, 15: -2, 16: -2, 17: -2, 18: -2, 19: -3,
  20: -3, 21: -3, 23: -3, 24: -1, 25: -1, 26: 1, 27: 1, 28: 2, 29: 1, 31: -2, 32: 2, 33: 1, 34: 1, 35: 2, 36: 2, 37: 1, 38: 7, 39: 6, 41: 1, 42: 2,
  43: 2, 44: -3, 45: -1, 46: -2, 48: -2, 49: -3, 50: -1, 51: -2, 52: -2, 53: -2, 54: -2, 55: 3, 57: 1, 58: 1, 59: -1, 60: -2, 61: -4, 63: 2, 71: 1,
  72: 1, 73: 1, 74: 1, 75: 1, 78: 1, 79: 1, 80: -1, 81: -1, 82: 1, 84: -1, 85: -2, 86: -1, 87: -2, 88: -3, 89: -1, 90: -3, 91: -1, 93: -2, 94: -2,
  95: -2, 97: -3, 98: 1, 99: -2, 100: -2, 101: -2, 102: 14, 103: -2, 104: 1, 105: 1, 107: -1, 108: 2, 109: -2, 112: -3, 113: 3, 114: -1, 115: 2,
  116: -1, 117: 3, 118: 3, 119: 5, 120: -7, 121: -7, 122: 1, 123: -4, 124: -3, 125: -4, 126: -6, 127: 3, 166: 4, 248: -3, 249: -4, 250: -2, 252: -2,
  253: -2, 255: -2, 376: -2, 380: -2, 381: -4, 382: -3, 383: -1, 507: -3, 508: 3, 509: -5, 510: 2, 511: 4, 634: 2, 636: 1, 638: 4, 762: 2, 764: -5,
  765: -4, 766: 2, 893: -4, 1021: -8, 1024: -2, 1025: -2, 1026: -2, 1027: -4, 1029: -4, 1030: -3, 1035: -3, 1036: -2, 1038: -2, 1040: -4, 1041: -6,
  1043: -5, 1045: -3, 1048: -2, 1049: -3, 1050: 1, 1051: 1, 1052: 2, 1055: 1, 1062: 3, 1063: 3, 1072: -3, 1074: -3, 1085: -5, 1086: 1, 1087: -2,
  1105: 1, 1139: 5, 1140: 2, 1142: 4, 1149: -4, 1166: -2, 1277: -5, 2048: -2, 2053: -2, 2054: -2, 2064: -3, 2067: -5, 2072: -1, 2073: -1, 2076: 3,
  2087: 1, 2110: 2, 2111: -4, 3076: 3, 3078: -2, 4112: -2, 4113: -3, 4120: -2, 4148: -2,
};
