import { REAL_TONES, type RealLayer } from './real-tones';
import { addNoise, createRandom, normalize, RATE, struck, sustained, type Formant, type Mode, type NoiseBurst, type Spectrum, type Strike, type Wave } from './waves';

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
}

export type Tone = Layer[];

// --- Struck and plucked sounds ---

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

const plucked = (body: StringBody, extra: Omit<Strike, 'modes'> = {}) => (hz: number): Wave => struck({ modes: stringModes(hz, body), ...extra }, hz);
/** Bars, bells and drums; the times are for the note at 440 Hz */
const bar = (modes: Mode[], extra: Omit<Strike, 'modes'> = {}) => (hz: number): Wave =>
  struck({ modes: modes.map(([ratio, strength, time]) => [ratio, strength, time * (440 / hz) ** 0.4]), ...extra }, hz);
const tone = (spectrum: Spectrum | ((hz: number) => Spectrum)) => (hz: number): Wave =>
  sustained(typeof spectrum === 'function' ? spectrum(hz) : spectrum, hz);

const piano = (bright: number, unison: number, cents = 0): Layer => ({
  // The hammer is harder and the string stiffer at the top; the first strong sound dies away sooner than the rest
  wave: hz => struck({
    modes: stringModes(hz, { rings: 7, at: 0.12, bright: bright + hz * 1.5, slope: 0.95, damping: 1.2, stiffness: 0.00015 * (hz / 220) ** 0.9 })
      .flatMap(([ratio, strength, time]): Mode[] => [[ratio, strength * 0.6, time * 0.35], [ratio, strength * 0.4, time]]),
    knock: [0.05, 900, 0.05], unison,
  }, hz, 7),
  cents, release: 0.35, cutoff: 9000,
});
const electricPiano = (tine: number, bright: number): Layer => ({
  wave: bar([[1, 1, 4], [2, 0.22 * bright, 2.2], [3, 0.12 * bright, 1.4], [4, 0.05 * bright, 1], [7.05, tine, 0.35], [14.1, tine / 3, 0.15]]),
  release: 0.3, cutoff: 7000, tremolo: 0.12,
});

const guitar = (rings: number, at: number, bright: number, extra: Omit<Strike, 'modes'> = {}): Layer =>
  ({ wave: plucked({ rings, at, bright, slope: 0.6, damping: 1.4 }, extra), release: 0.25, cutoff: 9000 });
const bass = (rings: number, at: number, bright: number, knock?: Strike['knock']): Layer =>
  ({ wave: plucked({ rings, at, bright, slope: 0.6, damping: 2 }, { knock }), release: 0.15, cutoff: 5000 });

// --- Sustained sounds ---

const VIOLIN_BODY: Formant[] = [[290, 0.25, 5], [480, 0.3, 5], [1000, 0.4, -5], [2600, 0.7, 6]];
const CELLO_BODY: Formant[] = [[110, 0.4, 4], [220, 0.4, 5], [600, 0.5, -4], [1600, 0.7, 4]];
const AAH: Formant[] = [[700, 0.35, 16], [1100, 0.3, 11], [2700, 0.3, 3], [3400, 0.3, 0]];
const OOH: Formant[] = [[350, 0.4, 16], [780, 0.35, 8], [2500, 0.3, 2]];

const bowed = (formants: Formant[], extra: Partial<Layer> = {}): Layer => ({
  wave: tone({ slope: 1, top: 5500, formants, cents: 5, breath: 0.04 }), attack: 0.09, release: 0.2, cutoff: 8000, opens: 1, opening: 0.12, vibrato: 14, ...extra,
});
const section = (cents: number, attack: number, extra: Partial<Layer> = {}): Layer => ({
  wave: tone({ slope: 1.15, top: 4000, formants: VIOLIN_BODY, cents, breath: 0.012 }), attack, release: 0.5, cutoff: 7500, ...extra,
});
const brass = (top: number, extra: Partial<Layer> = {}, formants: Formant[] = [[1200, 0.8, 5]], cents = 3): Layer => ({
  wave: tone({ slope: 0.75, top, formants, cents, breath: 0.01 }), attack: 0.035, release: 0.13, cutoff: 7000, opens: 2.2, opening: 0.07, vibrato: 5, ...extra,
});
const reed = (spectrum: Spectrum, extra: Partial<Layer> = {}): Layer => ({
  wave: tone({ top: 5000, cents: 3, breath: 0.03, ...spectrum }), attack: 0.04, release: 0.1, cutoff: 8000, opens: 1.2, opening: 0.05, vibrato: 9, ...extra,
});
const flute = (harmonics: number[], breath: number, extra: Partial<Layer> = {}): Layer => ({
  wave: tone({ harmonics, breath, cents: 3 }), attack: 0.05, release: 0.12, vibrato: 10, ...extra,
});
/** Drawbars of an organ: 16', 5 1/3', 8', 4', 2 2/3', 2', 1 3/5', 1 1/3', 1' */
const drawbars = (bars: number[], cents = 2): Layer => {
  const harmonics: number[] = Array(16).fill(0);
  [1, 3, 2, 4, 6, 8, 10, 12, 16].forEach((harmonic, i) => { harmonics[harmonic - 1] = bars[i] / 8; });
  return { wave: tone({ harmonics, cents }), semitones: -12, attack: 0.006, release: 0.06 };
};
const pipes = (stops: number[], extra: Partial<Layer> = {}): Layer => {
  const harmonics: number[] = Array(48).fill(0);
  for (const stop of stops) for (let k = 1; k * stop <= 48; k++) harmonics[k * stop - 1] += k ** -1.3;
  return { wave: tone({ harmonics, cents: 4, top: 7000, breath: 0.015 }), semitones: -12, attack: 0.05, release: 0.35, ...extra };
};
const saw = (extra: Partial<Layer> = {}, cents = 2): Layer => ({ wave: tone({ slope: 1, top: 11000, cents }), attack: 0.005, release: 0.12, cutoff: 6000, ...extra });
const square = (extra: Partial<Layer> = {}, cents = 2): Layer => ({ wave: tone({ slope: 1, even: 0.02, top: 11000, cents }), attack: 0.005, release: 0.1, cutoff: 6000, ...extra });
const pad = (spectrum: Spectrum, extra: Partial<Layer> = {}): Layer => ({ wave: tone({ cents: 22, top: 4000, ...spectrum }), attack: 0.35, release: 1.1, ...extra });
const detuned = (layer: Layer, cents: number): Layer[] =>
  [-1, 1].map(side => ({ ...layer, gain: (layer.gain ?? 1) * 0.7, cents: side * cents, pan: side * 0.4 }));

const drivenGuitar = (drive: number, top: number, sustain: number): Layer[] => [
  { wave: tone({ slope: 0.55, top, formants: [[110, 0.7, 4], [700, 0.7, -3], [2300, 0.6, 7]], cents: 4, breath: 0.03 * drive }), attack: 0.004, decay: 5, sustain, release: 0.12, cutoff: 7000, vibrato: 5 },
  { ...guitar(2.5, 0.13, 5000, { drive }), gain: 0.6 },
];

// --- Effects without a pitch ---

const effect = (seconds: number, loop: boolean, draw: (data: Float32Array, random: () => number) => void) => (): Wave => {
  const data = new Float32Array(Math.round(seconds * RATE));
  draw(data, createRandom(data.length));
  return { data: normalize(data), hz: 0, loop };
};
const bursts = (seconds: number, loop: boolean, count: number, burst: (random: () => number, i: number) => NoiseBurst) =>
  effect(seconds, loop, (data, random) => { for (let i = 0; i < count; i++) addNoise(data, random, burst(random, i)); });
/** A tone whose pitch in Hz and strength follow the time in seconds */
const sweep = (seconds: number, loop: boolean, hzAt: (t: number) => number, levelAt: (t: number) => number) => effect(seconds, loop, data => {
  let phase = 0;
  for (let i = 0; i < data.length; i++) {
    phase += (2 * Math.PI * hzAt(i / RATE)) / RATE;
    data[i] = Math.sin(phase) * levelAt(i / RATE);
  }
});

const SYNTH_BRASS: Partial<Layer> = { attack: 0.02, cutoff: 4500, opens: 2.5, opening: 0.12, release: 0.2 };
const BELL: Mode[] = [[1, 0.8, 4], [2, 0.6, 3], [2.4, 0.5, 2.2], [3, 0.5, 1.8], [4.5, 0.35, 1.2], [5.33, 0.3, 1], [6.7, 0.2, 0.7]];
const GLASS: Mode[] = [[1, 1, 3], [2.76, 0.5, 1.4], [5.4, 0.3, 0.6], [8.9, 0.12, 0.25]];
const CHIP: Mode[] = [[1, 1, 1.6], [2, 0.5, 1.2], [3, 0.35, 0.8], [5, 0.25, 0.5], [7, 0.15, 0.3]];
const strings = section(16, 0.12), choir = pad({ slope: 1, formants: AAH, cents: 18, breath: 0.05 }, { attack: 0.12, release: 0.5, vibrato: 6 });
const brightBell = { wave: bar(GLASS), release: 1 };

/** Sounds computed from formulas, by General MIDI program */
const FORMULAS: Record<number, Tone> = {
  // Pianos
  2: [piano(3400, 3), { ...electricPiano(0.05, 1), gain: 0.4 }], 4: [electricPiano(0.12, 1)],
  5: [electricPiano(0.28, 0.7), { ...electricPiano(0.1, 0.3), cents: 8, gain: 0.6 }],
  6: [{ wave: plucked({ rings: 5, at: 0.09, bright: 9000, slope: 0.35, damping: 0.8 }, { knock: [0.08, 3500, 0.02] }), release: 0.12 }],
  7: [{ wave: plucked({ rings: 4, at: 0.06, bright: 5000, slope: 0.3, damping: 0.8 }), release: 0.06, cutoff: 5000 }],
  // Chromatic percussion
  8: [{ wave: bar([[1, 1, 1.6], [2, 0.12, 1], [4, 0.25, 0.5], [7.6, 0.08, 0.2]]), release: 0.5 }],
  10: [{ wave: bar([[1, 1, 1.8], [2, 0.1, 0.9], [6.27, 0.3, 0.4], [9.4, 0.08, 0.2]], { knock: [0.04, 5000, 0.01] }), release: 1 }],
  15: [{ wave: plucked({ rings: 3, at: 0.1, bright: 7000, slope: 0.6 }, { unison: 7, knock: [0.06, 2500, 0.01] }), release: 0.8 }],
  // Organs
  17: [drawbars([8, 8, 8, 0, 0, 0, 0, 0, 0]), { wave: bar([[3, 1, 0.35]]), gain: 0.5, release: 0.05 }],
  20: [reed({ slope: 0.9, even: 0.8, formants: [[900, 0.8, 5]], cents: 5 }, { attack: 0.09, vibrato: 0 })],
  22: [reed({ slope: 0.6, even: 0.7, formants: [[1800, 0.7, 8]], cents: 4 }, { vibrato: 8 })],
  // Guitars
  26: [guitar(3, 0.3, 1500)], 31: [{ wave: bar([[2, 1, 3], [4, 0.3, 1.6], [6, 0.12, 0.8]]), release: 0.4 }],
  // Basses
  35: [{ ...bass(3, 0.3, 800), attack: 0.03, vibrato: 12 }], 36: [bass(1.8, 0.07, 5000, [0.2, 2800, 0.02])], 37: [bass(1.6, 0.05, 6500, [0.25, 3500, 0.02])],
  38: [saw({ cutoff: 1400, opens: -1.8, opening: 0.18, decay: 1.2, sustain: 0.6 })], 39: [square({ cutoff: 900, opens: -1.5, opening: 0.12, decay: 0.8, sustain: 0.6 })],
  // Solo and plucked strings
  // Ensembles
  50: detuned(saw({ attack: 0.09, release: 0.5, cutoff: 5000 }, 12), 8), 51: detuned(saw({ attack: 0.35, release: 0.9, cutoff: 3200 }, 14), 9),
  54: [pad({ slope: 1, formants: [[500, 0.5, 12], [1700, 0.4, 8]], cents: 12 }, { attack: 0.07, release: 0.4, vibrato: 6 })],
  55: [
    { ...section(20, 0.004), decay: 0.35, sustain: 0.02, release: 0.3 }, { ...brass(6000, {}, undefined, 14), semitones: -12, decay: 0.35, sustain: 0.02, release: 0.3 },
    { wave: bar([[0.5, 1, 0.6], [0.8, 0.6, 0.4]], { knock: [1, 300, 0.12] }), gain: 0.6 },
  ],
  // Brass
  62: detuned(saw(SYNTH_BRASS, 4), 7), 63: detuned(saw({ ...SYNTH_BRASS, attack: 0.05, cutoff: 2800, opens: 1.5 }, 5), 6),
  // Reeds
  // Pipes
  75: [flute([1, 0.05, 0.12], 0.15, { attack: 0.03 })], 76: [flute([1, 0.06, 0.03], 0.6, { attack: 0.04 })], 77: [flute([1, 0.5, 0.35, 0.15, 0.1], 0.35, { vibrato: 25 })],
  78: [flute([1, 0.02], 0.03, { vibrato: 18 })],
  // Synthesizer leads
  80: detuned(square({ vibrato: 6 }), 4), 81: detuned(saw({ vibrato: 6 }), 6), 82: [flute([1, 0.3, 0.12, 0.1], 0.18, { attack: 0.03 })],
  83: [square({ cutoff: 4000 }), { ...flute([1], 1.2), decay: 0.12, sustain: 0, gain: 0.5 }], 84: [...drivenGuitar(4, 4200, 0.7), saw({ gain: 0.4 })],
  85: [pad({ slope: 0.9, formants: AAH, cents: 9 }, { attack: 0.04, release: 0.2 }), saw({ gain: 0.3 })], 86: [saw({}, 4), saw({ semitones: 7, gain: 0.8 }, 4)],
  87: [saw({ cutoff: 3500 }), saw({ semitones: -12, cutoff: 1500, gain: 0.9 })],
  // Synthesizer pads
  88: [{ ...brightBell, gain: 0.8 }, pad({ slope: 1.1 }, { attack: 0.2 })], 89: [pad({ slope: 1.5, top: 1800, cents: 16 }, { attack: 0.4, release: 1.4 })],
  90: detuned(saw({ attack: 0.03, release: 0.5, cutoff: 5500 }, 8), 9), 91: [pad({ slope: 1.1, formants: AAH, cents: 25, breath: 0.1 }, { attack: 0.5 })],
  92: [pad({ harmonics: [1, 0.1, 0.4, 0.05, 0.15], cents: 12 }, { attack: 0.5, vibrato: 6 })],
  93: [pad({ slope: 0.7, even: 0.4, cents: 20, top: 6000 }, { attack: 0.3 }), { ...brightBell, gain: 0.3 }],
  94: [pad({ slope: 1, formants: AAH, cents: 28, top: 5500 }, { attack: 0.6, release: 1.5 })],
  95: [pad({ slope: 0.8, cents: 20, top: 7000 }, { cutoff: 5000, opens: 3, opening: 1.6 })],
  // Synthesizer effects
  96: [{ ...brightBell, gain: 0.8 }, { ...brightBell, delay: 0.18, gain: 0.35, pan: 0.6 }, pad({ slope: 1.3 }, { gain: 0.5 })],
  97: [pad({ slope: 1 }), pad({ slope: 1 }, { semitones: 7, gain: 0.7 })], 98: [{ wave: bar(BELL), release: 1.2 }],
  99: [guitar(3, 0.2, 2500), pad({ slope: 1.3 }, { gain: 0.6 })],
  100: [{ wave: bar(CHIP), release: 0.8 }, pad({ slope: 0.8, formants: AAH, top: 7000 }, { gain: 0.6, attack: 0.1 })],
  101: [pad({ slope: 0.9, breath: 0.25, cents: 35 }, { cutoff: 4000, opens: 2, opening: 1.2, tremolo: 0.3 })],
  102: [0, 0.25, 0.5, 0.75].map((delay, i) => ({ ...square({ cutoff: 3000, decay: 0.35, sustain: 0.15, release: 0.4 }, 6), delay, gain: 0.55 ** i, pan: i % 2 ? 0.5 : -0.5 })),
  103: [{ wave: plucked({ rings: 3, at: 0.08, bright: 6000, slope: 0.4 }, { unison: 9 }), release: 0.8 }, pad({ slope: 1.1 }, { gain: 0.5 })],
  // Strings of the world
  104: [{ wave: plucked({ rings: 3, at: 0.05, bright: 8000, slope: 0.15, damping: 0.5 }, { unison: 5 }), release: 0.4 }],
  106: [guitar(0.7, 0.06, 5000, { knock: [0.25, 1200, 0.03] })], 107: [guitar(2.2, 0.08, 6500, { knock: [0.08, 3000, 0.012] })],
  111: [reed({ slope: 0.4, formants: [[1300, 0.5, 12], [3000, 0.5, 8]] }, { vibrato: 20 })],
  // Percussion
  112: [{ wave: bar([[1, 1, 1.4], [2.7, 0.6, 1], [5.2, 0.4, 0.6], [7.9, 0.2, 0.3]]), release: 1.2 }],
  113: [{ wave: bar([[1, 1, 0.5], [1.48, 0.5, 0.4], [2.7, 0.4, 0.25], [4.1, 0.2, 0.15]]), release: 0.4 }],
  115: [{ wave: bar([[1, 1, 0.1], [2.6, 0.5, 0.05]], { knock: [0.2, 2000, 0.01] }) }],
  116: [{ wave: bar([[1, 1, 0.9], [1.6, 0.6, 0.5], [2.2, 0.4, 0.3]], { knock: [2.5, 500, 0.08] }), semitones: -12, release: 0.8 }],
  117: [{ wave: bar([[1, 1, 0.8], [1.6, 0.5, 0.4], [2.3, 0.3, 0.3]], { knock: [1.5, 900, 0.04] }), release: 0.5 }],
  118: [{ wave: bar([[1, 1, 1], [2, 0.3, 0.3]], { knock: [2, 1500, 0.03] }), semitones: -12, release: 0.5 }],
  119: [{ wave: effect(2, false, (data, random) => { addNoise(data, random, { strength: 1, from: 3000, to: 14000, seconds: 0.08, attack: 1.8 }); }), release: 0.1 }],
  // Sound effects
  120: [{ wave: bursts(0.4, false, 2, (_, i) => ({ strength: 1, from: 1500, to: 6000, seconds: 0.12, start: i * 0.1, attack: 0.05 })) }],
  121: [{ wave: bursts(0.7, false, 1, () => ({ strength: 1, from: 600, to: 5000, seconds: 0.4, attack: 0.15 })) }],
  122: [{ wave: bursts(8, true, 2, (_, i) => ({ strength: 1, from: 200, to: 4000, seconds: 4, start: i * 3.8, attack: 1.4 })), attack: 0.4, release: 1.5 }],
  123: [{ wave: sweep(1.6, true, t => 3200 + 900 * Math.sin(t * 95) + 500 * Math.sin(t * 13), t => Math.max(0, Math.sin(t * 7.85)) ** 2) }],
  124: [{ wave: sweep(3, true, t => (Math.floor(t * 40) % 2 ? 1400 : 1150), t => (t < 1.6 ? 1 : 0)) }],
  125: [{ wave: bursts(2, true, 22, (_, i) => ({ strength: 1, from: 60, to: 900, seconds: 0.09, start: i / 11, attack: 0.02 })), attack: 0.2, release: 0.6 }],
  126: [{ wave: bursts(3, true, 260, random => ({ strength: 0.4 + random(), from: 700, to: 4500, seconds: 0.03, start: random() * 2.95 })), attack: 0.3, release: 1 }],
  127: [{ wave: bursts(1.2, false, 2, (_, i) => (i ? { strength: 0.7, from: 60, to: 700, seconds: 1 } : { strength: 2, from: 300, to: 9000, seconds: 0.15 })), release: 0.6 }],
};

/** The 128 instruments of General MIDI */
export const TONES: (Tone | RealLayer[])[] = Array.from({ length: 128 }, (_, program) => REAL_TONES[program] ?? FORMULAS[program]);


/** Changes in dB that make the instruments equally loud, by program */
export const LEVELS: Record<number, number> = {
  0: -4, 1: -5, 3: -3, 4: 3, 5: -4, 6: -4, 7: -4, 8: 2, 10: 2, 11: -4, 12: -4, 13: -2, 14: -5, 15: -6, 16: -9, 17: -10, 18: -12, 19: -9, 20: -3, 21: -1,
  24: -2, 25: -1, 26: 4, 29: 2, 30: 3, 31: 3, 32: 5, 35: 2, 37: -3, 38: 4, 39: 5, 41: 5, 42: 4, 43: 7, 44: -8, 45: -2, 46: 3, 47: 3, 48: -6, 49: -4, 50: -4,
  51: -7, 52: -2, 54: -1, 57: -4, 58: 2, 59: -4, 61: -7, 63: 3, 64: -2, 68: 3, 71: 5, 72: 5, 73: 2, 74: 2, 75: 2, 76: 3, 77: -4, 78: 7, 79: 9, 81: 2, 82: 4,
  83: 4, 84: 2, 85: -4, 86: 3, 87: 2, 88: -3, 90: -6, 92: -2, 93: -3, 96: 2, 97: -5, 98: 2, 101: -8, 102: 9, 103: -5, 105: 5, 107: 3, 108: 5, 109: 3, 110: 2,
  113: 6, 116: 7, 118: 10, 120: -8, 121: -20, 124: -18, 125: -10,
};
