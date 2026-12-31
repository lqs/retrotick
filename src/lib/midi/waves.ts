// Sounds computed from formulas: the "wave memory" of the synthesizer.

/** Sample rate of the computed sounds */
export const RATE = 44100;
const TOP_HZ = 17000;
const TAU = 2 * Math.PI;

export interface Wave {
  data: Float32Array;
  /** The right side of a sound that is stereo; `data` is then the left one */
  right?: Float32Array;
  /** Pitch of the sound; 0 when it has none */
  hz: number;
  loop: boolean;
  /** Seconds at which the loop starts, which goes on to the end */
  loopStart?: number;
}

/** Random numbers from 0 to 1, always the same ones */
export function createRandom(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bring a sound to an RMS of 0.1 over its loudest part */
export function normalize(data: Float32Array, right: Float32Array | null = null): Float32Array {
  const part = Math.round(RATE / 10);
  let loudest = 0;
  for (let start = 0; start < data.length; start += part) {
    const end = Math.min(data.length, start + part);
    let sum = 0;
    for (let i = start; i < end; i++) sum += right ? (data[i] * data[i] + right[i] * right[i]) / 2 : data[i] * data[i];
    loudest = Math.max(loudest, sum / part);
  }
  const scale = loudest ? 0.1 / Math.sqrt(loudest) : 0;
  for (const side of right ? [data, right] : [data]) for (let i = 0; i < side.length; i++) side[i] *= scale;
  return data;
}

/** In-place inverse FFT; the length is a power of two */
function inverseFft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2, stepRe = Math.cos(TAU / size), stepIm = Math.sin(TAU / size);
    for (let start = 0; start < n; start += size) {
      let wRe = 1, wIm = 0;
      for (let a = start, b = start + half; a < start + half; a++, b++) {
        const tRe = re[b] * wRe - im[b] * wIm, tIm = re[b] * wIm + im[b] * wRe;
        re[b] = re[a] - tRe; im[b] = im[a] - tIm;
        re[a] += tRe; im[a] += tIm;
        const next = wRe * stepRe - wIm * stepIm;
        wIm = wRe * stepIm + wIm * stepRe;
        wRe = next;
      }
    }
  }
}

/** A resonance: centre in Hz, width in octaves, gain in dB */
export type Formant = [hz: number, octaves: number, dB: number];

export interface Spectrum {
  /** Strength of the harmonics: a list, or `k ** -slope` */
  harmonics?: number[];
  slope?: number;
  /** Strength of the even harmonics against the odd ones */
  even?: number;
  /** Where the harmonics start to die away, in Hz */
  top?: number;
  formants?: Formant[];
  /** How far players or strings are apart, in cents; this makes the sound live */
  cents?: number;
  /** Noise of breath or bow around the harmonics */
  breath?: number;
}

const LOOP = 1 << 16;

export const formantGain = (formants: Formant[] | undefined, hz: number): number => {
  let dB = 0;
  for (const [centre, octaves, gain] of formants ?? []) dB += gain * Math.exp(-((Math.log2(hz / centre) / octaves) ** 2));
  return 10 ** (dB / 20);
};

/** From this width on a sound is that of many, and fills the space between the loudspeakers */
const WIDE_CENTS = 7;

/** Every harmonic is a narrow band of random phases */
function band(spectrum: Spectrum, wanted: number, seed: number): Wave {
  const { harmonics, slope = 1, even = 1, top = 8000, formants, cents = 3, breath = 0 } = spectrum;
  const binHz = RATE / LOOP, fundamental = Math.max(1, Math.round(wanted / binHz)), hz = fundamental * binHz;
  const re = new Float32Array(LOOP), im = new Float32Array(LOOP), random = createRandom(fundamental * 7 + LOOP + seed);
  const add = (bin: number, amount: number): void => {
    const phase = random() * TAU;
    re[bin] += amount * Math.cos(phase); im[bin] += amount * Math.sin(phase);
  };
  const last = Math.floor(TOP_HZ / hz);
  for (let k = 1; k <= last; k++) {
    const amount = (harmonics ? harmonics[k - 1] ?? 0 : k ** -slope * (k % 2 ? 1 : even))
      * formantGain(formants, k * hz) / (1 + ((k * hz) / top) ** 4);
    if (amount < 1e-5) continue;
    const centre = k * fundamental, width = centre * (2 ** (cents / 1200) - 1);
    if (width < 0.4) { add(centre, amount); continue; }
    const reach = Math.ceil(width * 2.5), norm = Math.sqrt(1 / (width * Math.sqrt(Math.PI)));
    for (let bin = Math.max(1, centre - reach); bin <= centre + reach && bin < LOOP / 2; bin++) {
      add(bin, amount * norm * Math.exp(-(((bin - centre) / width) ** 2) / 2));
    }
  }
  if (breath) {
    const scale = breath / Math.sqrt(LOOP / 8);
    for (let bin = Math.round(200 / binHz); bin < LOOP / 2; bin++) {
      const at = bin * binHz;
      add(bin, scale * formantGain(formants, at) / (1 + (at / 5000) ** 2) / (1 + (hz / at) ** 4));
    }
  }
  inverseFft(re, im);
  return { data: re, hz, loop: true };
}

/** A sustained sound that loops without a seam */
export function sustained(spectrum: Spectrum, wanted: number): Wave {
  const wave = band(spectrum, wanted, 0), right = (spectrum.cents ?? 0) >= WIDE_CENTS ? band(spectrum, wanted, 1).data : undefined;
  normalize(wave.data, right);
  return { ...wave, right };
}

/** One way in which a body vibrates: frequency as a multiple of the pitch, strength, seconds until it has died away */
export type Mode = [ratio: number, strength: number, seconds: number];

export interface Strike {
  modes: Mode[];
  /** Click of the hammer or finger: strength, pitch in Hz, seconds */
  knock?: [strength: number, hz: number, seconds: number];
  /** Copies of each mode that are this many cents apart */
  unison?: number;
  /** Harder clipping of the whole sound */
  drive?: number;
}

/** A struck or plucked sound: the modes of the body, each dying away at its own pace */
export function struck({ modes, knock, unison = 0, drive = 0 }: Strike, hz: number, maxSeconds = 6): Wave {
  const audible = modes.filter(([ratio, strength]) => ratio * hz < TOP_HZ && Math.abs(strength) > 1e-4);
  const seconds = Math.min(maxSeconds, Math.max(0.08, ...audible.map(m => m[2])));
  const data = new Float32Array(Math.ceil(seconds * RATE)), random = createRandom(Math.round(hz * 16) + modes.length);
  for (const [ratio, strength, time] of audible) {
    for (const side of unison ? [-1, 1] : [0]) {
      const step = (TAU * hz * ratio * 2 ** ((side * unison) / 2400)) / RATE, decay = 10 ** (-3 / (time * RATE));
      const c = 2 * decay * Math.cos(step), d = decay * decay, phase = side ? random() * 0.8 : 0;
      const amount = side ? strength * (side > 0 ? 0.6 : 0.4) : strength;
      // y[n] = decay^n sin(step n + phase), computed from the two values before
      let before = (amount * Math.sin(phase - step)) / decay, now = amount * Math.sin(phase);
      const end = Math.min(data.length, Math.ceil(time * 1.3 * RATE));
      for (let i = 0; i < end; i++) {
        data[i] += now;
        const next = c * now - d * before;
        before = now; now = next;
      }
    }
  }
  if (knock) addNoise(data, random, { strength: knock[0], from: knock[1] / 1.6, to: knock[1] * 1.6, seconds: knock[2] });
  if (drive) for (let i = 0; i < data.length; i++) data[i] = Math.tanh(data[i] * drive);
  const fade = Math.min(data.length, RATE >> 2);
  for (let i = 0; i < fade; i++) data[data.length - 1 - i] *= i / fade;
  return { data: normalize(data), hz, loop: false };
}

export interface NoiseBurst {
  strength: number;
  /** The band that is let through, in Hz */
  from: number;
  to: number;
  seconds: number;
  start?: number;
  attack?: number;
}

/** Add noise that dies away */
export function addNoise(data: Float32Array, random: () => number, { strength, from, to, seconds, start = 0, attack = 0 }: NoiseBurst): void {
  const lowPass = 1 - Math.exp((-TAU * Math.min(to, RATE / 2.2)) / RATE), highPass = 1 - Math.exp((-TAU * from) / RATE);
  const decay = 10 ** (-3 / (seconds * RATE)), first = Math.floor(start * RATE), rise = Math.max(1, attack * RATE);
  const end = Math.min(data.length, first + Math.ceil((seconds * 1.2 + attack) * RATE));
  let low1 = 0, low2 = 0, high1 = 0, high2 = 0, level = strength;
  for (let i = first; i < end; i++) {
    low1 += lowPass * (random() * 2 - 1 - low1);
    low2 += lowPass * (low1 - low2);
    high1 += highPass * (low2 - high1);
    high2 += highPass * (low2 - high1 - high2);
    const age = i - first;
    if (age > rise) level *= decay;
    data[i] += (low2 - high1 - high2) * level * Math.min(1, age / rise);
  }
}
