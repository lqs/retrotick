// Synthesizers: sounds that an electronic instrument makes, computed from formulas as such an instrument does.
import { detuned, type Layer, type Tone } from './layer';
import { struck, sustained, type Formant, type Mode, type Spectrum, type Strike, type Wave } from './waves';

interface StringBody {
  /** Seconds for which the note at 220 Hz rings */
  rings: number;
  /** Where the string is struck, as a part of its length */
  at: number;
  /** Hz above which the harmonics are weak */
  bright: number;
  slope?: number;
  /** How much sooner the high harmonics die away */
  damping?: number;
  stiffness?: number;
}

function stringModes(hz: number, { rings, at, bright, slope = 0.7, damping = 1, stiffness = 0.0001 }: StringBody): Mode[] {
  const modes: Mode[] = [], time = 2 * rings * (220 / hz) ** 0.5;
  for (let k = 1; k <= 50 && k * hz < 13000; k++) {
    const strength = Math.abs(Math.sin(Math.PI * k * at)) * k ** -slope * Math.exp((-k * hz) / bright);
    modes.push([k * Math.sqrt(1 + stiffness * k * k), strength, time / (1 + damping * ((k - 1) * hz) / 1200)]);
  }
  return modes;
}

export const plucked = (body: StringBody, extra: Omit<Strike, 'modes'> = {}) => (hz: number): Wave => struck({ modes: stringModes(hz, body), ...extra }, hz);
/** Bars, bells and drums; the times are for the note at 440 Hz */
export const bar = (modes: Mode[], extra: Omit<Strike, 'modes'> = {}) => (hz: number): Wave =>
  struck({ modes: modes.map(([ratio, strength, time]) => [ratio, strength, time * (440 / hz) ** 0.4]), ...extra }, hz);
const tone = (spectrum: Spectrum | ((hz: number) => Spectrum)) => (hz: number): Wave =>
  sustained(typeof spectrum === 'function' ? spectrum(hz) : spectrum, hz);

const guitar = (rings: number, at: number, bright: number, extra: Omit<Strike, 'modes'> = {}): Layer =>
  ({ wave: plucked({ rings, at, bright, slope: 0.6, damping: 1.4 }, extra), release: 0.25, cutoff: 9000 });

const AAH: Formant[] = [[700, 0.35, 16], [1100, 0.3, 11], [2700, 0.3, 3], [3400, 0.3, 0]];

export const flute = (harmonics: number[], breath: number, extra: Partial<Layer> = {}): Layer => ({
  wave: tone({ harmonics, breath, cents: 3 }), attack: 0.05, release: 0.12, vibrato: 10, ...extra,
});
export const saw = (extra: Partial<Layer> = {}, cents = 2): Layer => ({ wave: tone({ slope: 1, top: 11000, cents }), attack: 0.005, release: 0.12, cutoff: 6000, ...extra });
export const square = (extra: Partial<Layer> = {}, cents = 2): Layer => ({ wave: tone({ slope: 1, even: 0.02, top: 11000, cents }), attack: 0.005, release: 0.1, cutoff: 6000, ...extra });
export const pad = (spectrum: Spectrum, extra: Partial<Layer> = {}): Layer => ({ wave: tone({ cents: 22, top: 4000, ...spectrum }), attack: 0.35, release: 1.1, ...extra });

export const drivenGuitar = (drive: number, top: number, sustain: number): Layer[] => [
  { wave: tone({ slope: 0.55, top, formants: [[110, 0.7, 4], [700, 0.7, -3], [2300, 0.6, 7]], cents: 4, breath: 0.03 * drive }), attack: 0.004, decay: 5, sustain, release: 0.12, cutoff: 7000, vibrato: 5 },
  { ...guitar(2.5, 0.13, 5000, { drive }), gain: 0.6 },
];

export const SYNTH_BRASS: Partial<Layer> = { attack: 0.02, cutoff: 4500, opens: 2.5, opening: 0.12, release: 0.2 };
const BELL: Mode[] = [[1, 0.8, 5], [2, 0.6, 4], [2.4, 0.5, 3], [3, 0.5, 2.6], [4.5, 0.4, 2.2], [5.33, 0.4, 2], [6.7, 0.35, 1.6], [9.1, 0.3, 1.3], [12.3, 0.22, 1], [16.4, 0.15, 0.7]];
const GLASS: Mode[] = [[1, 1, 3], [2.76, 0.5, 1.4], [5.4, 0.3, 0.6], [8.9, 0.12, 0.25]];
const CHIP: Mode[] = [[1, 1, 1.6], [2, 0.5, 1.2], [3, 0.35, 0.8], [5, 0.25, 0.5], [7, 0.15, 0.3]];
const brightBell = { wave: bar(GLASS), release: 1 };

/** By General MIDI program */
export const SYNTHETIC: Record<number, Tone> = {
  // Basses
  38: [saw({ cutoff: 900, opens: -2.2, opening: 0.14, decay: 0.9, sustain: 0.12 })],
  39: [square({ cutoff: 1200, opens: -1.5, opening: 0.12, decay: 0.9, sustain: 0.25 })],
  // Ensembles
  50: detuned(saw({ attack: 0.09, release: 0.5, cutoff: 5000 }, 12), 8),
  51: detuned(saw({ attack: 0.35, release: 0.9, cutoff: 3200 }, 14), 9),
  54: [pad({ slope: 1, formants: [[500, 0.5, 12], [1700, 0.4, 8]], cents: 12 }, { attack: 0.07, release: 0.4, vibrato: 6 })],
  // Brass
  62: detuned(saw(SYNTH_BRASS, 4), 7),
  63: detuned(saw({ ...SYNTH_BRASS, attack: 0.05, cutoff: 2800, opens: 1.5 }, 5), 6),
  // Leads
  80: detuned(square({ vibrato: 6 }), 4),
  81: detuned(saw({ vibrato: 6 }), 6),
  82: [flute([1, 0.3, 0.12, 0.1], 0.18, { attack: 0.03 })],
  83: [square({ cutoff: 4000 }), { ...flute([1], 1.2), decay: 0.12, sustain: 0, gain: 0.5 }],
  84: [...drivenGuitar(4, 4200, 0.7), saw({ gain: 0.4 })],
  85: [pad({ slope: 0.9, formants: AAH, cents: 9 }, { attack: 0.04, release: 0.2 }), saw({ gain: 0.3 })],
  86: [saw({}, 4), saw({ semitones: 7, gain: 0.8 }, 4)],
  87: [saw({ cutoff: 3500 }), saw({ semitones: -12, cutoff: 1500, gain: 0.9 })],
  // Pads
  88: [{ ...brightBell, gain: 0.8 }, pad({ slope: 1.1 }, { attack: 0.2 })],
  89: [pad({ slope: 1.5, top: 1800, cents: 16 }, { attack: 0.4, release: 1.4 })],
  90: detuned(saw({ attack: 0.03, release: 0.5, cutoff: 5500 }, 8), 9),
  91: [pad({ slope: 1.1, formants: AAH, cents: 25, breath: 0.1 }, { attack: 0.5 })],
  92: [pad({ harmonics: [1, 0.1, 0.4, 0.05, 0.15], cents: 12 }, { attack: 0.5, vibrato: 6 })],
  93: [pad({ slope: 0.7, even: 0.4, cents: 20, top: 6000 }, { attack: 0.3 }), { ...brightBell, gain: 0.3 }],
  94: [pad({ slope: 1, formants: AAH, cents: 28, top: 5500 }, { attack: 0.6, release: 1.5 })],
  95: [pad({ slope: 0.8, cents: 20, top: 7000 }, { cutoff: 5000, opens: 3, opening: 1.6 })],
  // Effects
  96: [{ ...brightBell, gain: 0.8 }, { ...brightBell, delay: 0.18, gain: 0.35, pan: 0.6 }, pad({ slope: 1.3 }, { gain: 0.5 })],
  97: [pad({ slope: 1 }), pad({ slope: 1 }, { semitones: 7, gain: 0.7 })],
  98: [{ wave: bar(BELL), release: 1.2 }],
  99: [guitar(3, 0.2, 2500), pad({ slope: 1.3 }, { gain: 0.6 })],
  100: [{ wave: bar(CHIP), release: 0.8 }, pad({ slope: 0.8, formants: AAH, top: 7000 }, { gain: 0.6, attack: 0.1 })],
  101: [pad({ slope: 0.9, breath: 0.25, cents: 35 }, { cutoff: 4000, opens: 2, opening: 1.2, tremolo: 0.3 })],
  102: [0, 0.25, 0.5, 0.75].map((delay, i) => ({ ...square({ cutoff: 3000, decay: 0.35, sustain: 0.15, release: 0.4 }, 6), delay, gain: 0.55 ** i, pan: i % 2 ? 0.5 : -0.5 })),
  103: [{ wave: plucked({ rings: 3, at: 0.08, bright: 6000, slope: 0.4 }, { unison: 9 }), release: 0.8 }, pad({ slope: 1.1 }, { gain: 0.5 })],
};
