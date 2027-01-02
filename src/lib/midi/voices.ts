// Singers. The vocal folds give a buzz whose spectrum falls by 12 dB an octave, less when they sing louder; the tract from
// the throat to the lips resonates, and every singer has one of a different length.
import { describe, renderSustained } from './additive';
import type { RealLayer } from './layer';
import { createRandom, formantGain, normalize, type Formant, type Wave } from './waves';

/** Resonances of a man's vocal tract for a vowel */
export const AAH: Formant[] = [[680, 0.28, 24], [1080, 0.2, 19], [2500, 0.2, 15], [2950, 0.18, 14], [3500, 0.2, 9]];
export const OOH: Formant[] = [[340, 0.34, 24], [740, 0.25, 15], [2300, 0.22, 5], [2800, 0.2, 4]];
export const OPEN: Formant[] = [[560, 0.3, 24], [1500, 0.2, 18], [2450, 0.2, 16], [3100, 0.2, 13], [3800, 0.2, 9]];

/** How much shorter the tract of a woman is */
const WOMAN = 1.18, LOW_WOMAN = 55, HIGH_MAN = 64;
/** Groups of singers, with the length of their tracts and how they differ in pitch */
const GROUPS = [-0.055, 0.01, 0.07];

function tract(vowel: Formant[], hz: number, key: number, difference: number): Formant[] {
  const woman = Math.min(1, Math.max(0, (key - LOW_WOMAN) / (HIGH_MAN - LOW_WOMAN))), size = (1 + (WOMAN - 1) * woman) * (1 + difference);
  // Sopranos open the mouth until the first resonance is at least as high as the note
  return vowel.map(([at, width, gain], i): Formant => [i ? at * size : Math.max(at * size, hz * 1.02), width, gain]);
}

export const singers = (vowel: Formant[], extra: Partial<RealLayer> = {}, { attack = 0.11, breath = 0.02, players = 2 } = {}): RealLayer => ({
  wave: ({ hz, key, force }): Wave => {
    const random = createRandom(Math.round(hz) + vowel.length);
    const groups = GROUPS.map(difference => {
      const formants = tract(vowel, hz * (1 + difference * 0.01), key, difference), own = hz * 2 ** (((random() - 0.5) * 8) / 1200);
      return renderSustained(
        describe(k => k ** (-1.85 + force * 0.55) * formantGain(formants, k * own), at => breath * formantGain(formants, at) * Math.min(1, at / 900) * 0.5, attack), own,
        { players, apart: 9, vibrato: 30, rate: 5.2 + random() * 0.7, delay: 0.15, shimmer: 1.8, unsteady: 1.8, scoop: 35 });
    });
    const [{ data, right, ...rest }, ...others] = groups;
    // They all loop after the same time, but each has its own pitch; the first one names it
    for (const other of others) for (let i = 0; i < data.length; i++) { data[i] += other.data[i]; right![i] += other.right![i]; }
    normalize(data, right);
    return { ...rest, hz, data, right };
  },
  real: true, release: 0.35, ...extra,
});
