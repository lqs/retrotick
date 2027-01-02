// Bars, tines and bells. What they are made of and how they are held gives the ratios of their modes; how long the mallet
// touches them decides which of those it can excite.
import { renderStruck, type StruckOptions } from './additive';
import type { RealLayer } from './layer';
import { BANDS, ringing, type Model } from './models';

export interface Body {
  /** Ratio to the pitch, dB, seconds until it has died away on middle C */
  modes: [ratio: number, dB: number, seconds: number][];
  /** Milliseconds for which a soft stroke touches it, and a hard one */
  contact: [soft: number, hard: number];
  /** How much sooner it dies away for every octave: 1 is half the time */
  shorter: number;
  /** Noise of the stroke: dB against the strongest mode, Hz, seconds */
  knock: [dB: number, hz: number, seconds: number];
}

const LOWEST_BAND = 60, HIGHEST_BAND = 17000, C4 = 261.63;

function modelOf({ modes, contact, shorter, knock }: Body, hz: number, force: number): Model {
  const touch = (contact[0] * (contact[1] / contact[0]) ** force) / 1000, time = (C4 / hz) ** shorter;
  // A push that lasts half a period or longer cancels itself out
  const reached = (at: number): number => -10 * Math.log10(1 + (2 * at * touch) ** 4);
  return {
    key: 0, force, stiffness: 0, partial: () => new Float32Array(0), ratios: modes.map(([ratio]) => ratio),
    levels: modes.map(([ratio, dB, seconds]) => ringing(dB + reached(ratio * hz) - reached(hz), seconds * time, -24, 0)),
    noise: Array.from({ length: BANDS }, (_, band) => {
      const at = LOWEST_BAND * (HIGHEST_BAND / LOWEST_BAND) ** ((band + 0.5) / BANDS), away = Math.log2(at / knock[1]);
      return ringing(knock[0] - 14 + 8 * force - 5 * away * away, knock[2], -60, 0);
    }),
  };
}

export const barLike = (body: Body, options: StruckOptions = {}, extra: Partial<RealLayer> = {}): RealLayer =>
  ({ wave: ({ hz, force }) => renderStruck(modelOf(body, hz, force), hz, options), real: true, release: 0.6, ...extra });

/** Steel bars over wooden boxes, which answer to the lowest mode; felt hammers */
export const CELESTA: Body = { modes: [[1, 0, 3.6], [2, -22, 2], [2.756, -5, 1.4], [5.404, -6, 0.7], [8.933, -14, 0.35]], contact: [0.16, 0.07], shorter: 0.45, knock: [-16, 420, 0.06] };
/** Steel tongues that are held at one end and weighted with lead, torn by a pin */
export const MUSIC_BOX: Body = { modes: [[1, 0, 3.4], [2.002, -16, 1.8], [3.01, -14, 1.5], [6.27, -12, 0.7], [17.55, -24, 0.2]], contact: [0.12, 0.08], shorter: 0.4, knock: [-22, 4200, 0.02] };
/** A church bell: hum, prime, minor third, fifth and octave, and above them the modes that make the stroke. None is quite round, so each mode beats with its twin */
const twins = (modes: [number, number, number][]): [number, number, number][] => modes.flatMap(([ratio, dB, seconds], i): [number, number, number][] =>
  [[ratio * (1 - 0.0006 * (1 + (i % 3))), dB - 2, seconds], [ratio * (1 + 0.0006 * (1 + (i % 3))), dB - 7, seconds * 0.9]]);
export const CHURCH_BELL: Body = {
  modes: twins([[0.5, -6, 16], [1, -5, 7], [1.19, -2, 6], [1.5, -14, 3.5], [2, 0, 4.5], [2.52, -13, 2], [2.66, -12, 1.8], [3.01, -4, 2.4], [4.17, -7, 1.4], [5.44, -11, 0.9], [6.8, -14, 0.6], [8.22, -18, 0.4]]),
  contact: [0.6, 0.25], shorter: 0.5, knock: [-12, 1600, 0.05],
};
/** Smaller bells that are tuned and cast thicker */
export const CARILLON: Body = {
  modes: twins([[0.5, -9, 9], [1, -3, 5], [1.2, -5, 4], [1.5, -17, 2.2], [2, 0, 3], [3, -7, 1.4], [4.1, -12, 0.8], [5.3, -17, 0.5]]), contact: [0.35, 0.15], shorter: 0.6, knock: [-16, 2600, 0.03],
};
/** The two gongs of a telephone, and the clapper that goes from one to the other */
export const GONG: Body = { modes: [[1, 0, 1.1], [1.006, -5, 1.1], [2.72, -5, 0.7], [5.1, -11, 0.4]], contact: [0.1, 0.1], shorter: 0.3, knock: [-14, 5000, 0.01] };
