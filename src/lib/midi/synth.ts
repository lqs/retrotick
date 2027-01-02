import { findDrum } from './drum-sets';
import { createChorus, createReverb } from './effects';
import { isReal, type Layer, type RealLayer } from './layer';
import { Parts, type Part } from './parts';
import type { MidiEvent } from './smf';
import { SoundStore, type Sound } from './sound-store';
import { hzOf, soundOfDrum, soundOfTone, type SoundKey } from './sounds';
import { LEVELS, TONES } from './tone-map';

const MAX_VOICES = 128;
const VOLUME = 0.75;
const VIBRATO_HZ = 5.6, VIBRATO_DELAY = 0.35;

/** Something that MIDI messages can be sent to */
export interface MidiOutput {
  /** Send a message that takes effect after `delayMs` */
  send(data: number[], delayMs: number): void;
  silence(): void;
  /** Release all keys at the end of a song; what rings on may be heard */
  letRing?(): void;
  /** Get the sounds of a song ready that is about to play; resolves when it can start */
  prepare?(events: MidiEvent[]): Promise<void>;
}

/** Nobody plays a note twice in exactly the same way */
const UNEVEN_CENTS = 5, UNEVEN_DB = 1, UNEVEN_DRUM_CENTS = 24, UNEVEN_DRUM_DB = 1.6;
const uneven = (range: number): number => (Math.random() - 0.5) * range;
/** Notes that are at most this many seconds apart are played without a new attack; it starts where the sound is fully there */
const GAP = 0.03, CHORD = 0.05, AFTER_ATTACK = 0.16, SLUR = 0.035, WIDEST_SLUR = 12;

/** What has to be ready before a song starts, and how long it waits for that */
const READY_MS = 1500, LONGEST_WAIT_MS = 3000;
/** Seconds by which a note may be late when its sound was not ready */
const LATEST = 0.25;

interface Voice {
  channel: number;
  key: number;
  sources: AudioBufferSourceNode[];
  /** Turns the voice down when its key is released */
  releases: { gain: AudioParam; seconds: number }[];
  released: boolean;
  /** Its key is up, but the pedal holds it */
  held: boolean;
  start: number;
  releasedAt?: number;
  tone?: number;
  velocity?: number;
  group?: number;
  /** How many of its sounds play, and how many are still being computed */
  playing?: number;
  waiting?: number;
}

/** A part, with the controllers as GS sets them at the start */
class Channel {
  readonly input: GainNode;
  readonly bend: ConstantSourceNode;
  private readonly wheel: GainNode;
  private readonly panner: StereoPannerNode;
  private readonly reverb: GainNode;
  private readonly chorus: GainNode;
  pedal = false;
  /** Changes of the filter, envelope and vibrato (NRPN), -64 to 63 */
  edits: Record<number, number> = {};
  private values: Record<number, number> = {};
  private bendValue = 0;
  private bendRange = 2;
  private tuning = 0;
  private parameter: [kind: 'rpn' | 'nrpn', msb: number, lsb: number] = ['rpn', 127, 127];

  constructor(context: BaseAudioContext, readonly part: Part, dry: AudioNode, reverb: AudioNode, chorus: AudioNode, readonly vibrato: AudioNode) {
    this.input = new GainNode(context);
    this.panner = new StereoPannerNode(context);
    this.reverb = new GainNode(context);
    this.chorus = new GainNode(context);
    this.bend = new ConstantSourceNode(context, { offset: 0 });
    this.wheel = new GainNode(context, { gain: 0 });
    this.input.connect(this.panner).connect(dry);
    this.panner.connect(this.reverb).connect(reverb);
    this.panner.connect(this.chorus).connect(chorus);
    this.vibrato.connect(this.wheel);
    this.bend.start();
    this.reset(0);
  }

  /** Connect what bends the pitch of the whole part */
  tune(detune: AudioParam): void { this.bend.connect(detune); this.wheel.connect(detune); }

  reset(time: number): void {
    this.edits = {};
    this.bendRange = 2;
    this.tuning = 0;
    for (const [controller, value] of [[7, 100], [10, 64], [91, 40], [93, 0]]) this.control(controller, value, time);
    this.resetControllers(time);
  }

  resetControllers(time: number): void {
    this.parameter = ['rpn', 127, 127];
    for (const [controller, value] of [[1, 0], [11, 127], [64, 0]]) this.control(controller, value, time);
    this.setBend(0, time);
  }

  /** `value` is -1 to 1 */
  setBend(value: number, time: number): void {
    this.bendValue = value;
    this.bend.offset.setValueAtTime((value * this.bendRange + this.tuning) * 100, time);
  }

  control(controller: number, value: number, time: number): void {
    this.values[controller] = value;
    const { values } = this;
    switch (controller) {
      case 1: this.wheel.gain.setValueAtTime((value / 127) * 50, time); break;
      case 7: case 11:
        this.input.gain.setTargetAtTime((((values[7] ?? 100) / 127) * ((values[11] ?? 127) / 127)) ** 2, time, 0.004);
        break;
      case 10: this.panner.pan.setValueAtTime(Math.max(-1, (value - 64) / 63), time); break;
      case 64: this.pedal = value >= 64; break;
      case 91: this.reverb.gain.setValueAtTime(value / 127, time); break;
      case 93: this.chorus.gain.setValueAtTime(value / 127, time); break;
      case 98: this.parameter = ['nrpn', values[99] ?? 127, value]; break;
      case 99: this.parameter = ['nrpn', value, values[98] ?? 127]; break;
      case 100: this.parameter = ['rpn', values[101] ?? 127, value]; break;
      case 101: this.parameter = ['rpn', value, values[100] ?? 127]; break;
      case 6: {
        const [kind, msb, lsb] = this.parameter;
        if (kind === 'nrpn') { if (msb === 1) this.edits[lsb] = value - 64; break; }
        if (msb !== 0) break;
        if (lsb === 0) this.bendRange = value;
        else if (lsb === 1) this.tuning = Math.trunc(this.tuning) + (value - 64) / 64;
        else if (lsb === 2) this.tuning = value - 64;
        this.setBend(this.bendValue, time);
        break;
      }
    }
  }
}

// Parameters of a part that NRPN 1, x changes
const EDIT_CUTOFF = 0x20, EDIT_RESONANCE = 0x21, EDIT_ATTACK = 0x63, EDIT_DECAY = 0x64, EDIT_RELEASE = 0x66;
/** Twice as much for every 16 steps */
const factor = (edit = 0): number => 2 ** (edit / 16);

const CONTROL_PEDAL = 64, CONTROL_NOTES_OFF = 123;
/** What one synthesizer computed, the others need not */
let sounds: SoundStore | undefined;

/** A General MIDI and GS synthesizer, whose sounds are computed when they are first played */
export class GsSynth implements MidiOutput {
  private readonly dry: GainNode;
  private readonly parts = new Parts();
  private readonly channels: Channel[];
  private readonly sounds = (sounds ??= new SoundStore());
  private voices: Voice[] = [];

  constructor(private readonly context: BaseAudioContext, output: AudioNode = context.destination) {
    this.dry = new GainNode(context, { gain: VOLUME });
    // Keeps loud passages from clipping
    const limiter = new DynamicsCompressorNode(context, { threshold: -8, knee: 6, ratio: 12, attack: 0.002, release: 0.15 });
    this.dry.connect(limiter).connect(output);
    const reverb = createReverb(context, this.dry), chorus = createChorus(context, this.dry);
    const vibrato = new OscillatorNode(context, { frequency: VIBRATO_HZ });
    vibrato.start();
    this.channels = this.parts.all.map(part => new Channel(context, part, this.dry, reverb, chorus, vibrato));
  }

  send(data: number[], delayMs: number): void {
    const time = this.context.currentTime + Math.max(0, delayMs) / 1000, [status, first, second] = data;
    if (this.parts.send(data)) { for (const channel of this.channels) channel.reset(time); return; }
    if (status >= 0xF0) { this.system(data, time); return; }
    const channel = this.channels[status & 0xF];
    switch (status & 0xF0) {
      case 0x80: this.keyUp(channel, first, time); break;
      case 0x90: if (second) this.keyDown(channel, first, second, time); else this.keyUp(channel, first, time); break;
      case 0xB0: this.controller(channel, first, second, time); break;
      case 0xE0: channel.setBend((first + second * 128 - 8192) / 8192, time); break;
    }
  }

  prepare(events: MidiEvent[]): Promise<void> {
    const parts = new Parts(), first: Promise<unknown>[] = [], start = events.find(({ data }) => (data[0] & 0xF0) === 0x90)?.ms ?? 0;
    this.sounds.cancel();
    for (const { ms, data } of events) {
      parts.send(data);
      const [status, key, velocity] = data;
      if ((status & 0xF0) !== 0x90 || !velocity) continue;
      const { drums, program, tone } = parts.all[status & 0xF];
      const keys = drums ? [soundOfDrum(program, key, velocity)] : TONES[tone].map((layer, i) => soundOfTone(tone, i, key + (layer.semitones ?? 0), velocity));
      for (const sound of keys) {
        const ready = this.sounds.request(sound);
        if (ms <= start + READY_MS) first.push(ready);
      }
    }
    return Promise.race([Promise.all(first), new Promise(done => { setTimeout(done, LONGEST_WAIT_MS); })]).then(() => {});
  }

  silence(): void {
    for (const { sources } of this.voices) for (const source of sources) source.stop();
    this.voices = [];
  }

  letRing(): void {
    const now = this.context.currentTime;
    for (const channel of this.channels) { channel.control(CONTROL_PEDAL, 0, now); if (!channel.part.drums) this.controller(channel, CONTROL_NOTES_OFF, 0, now); }
  }

  private system(data: number[], time: number): void {
    const message = data.map(byte => byte.toString(16).padStart(2, '0')).join(' ');
    if (/^f0 7f .. 04 01/.test(message)) this.dry.gain.setValueAtTime(VOLUME * (data[6] / 127) ** 2, time);
  }

  private controller(channel: Channel, controller: number, value: number, time: number): void {
    const voices = this.voices.filter(v => v.channel === channel.part.number);
    if (controller === 121) channel.resetControllers(time);
    else if (controller === 120) for (const voice of voices) this.release(voice, time, 0.01);
    else if (controller >= 123) for (const voice of voices) this.release(voice, time);
    else channel.control(controller, value, time);
    if (!channel.pedal) for (const voice of voices) if (voice.held) this.release(voice, time);
  }

  private keyUp(channel: Channel, key: number, time: number): void {
    const voice = this.voices.find(v => v.channel === channel.part.number && v.key === key && !v.released && !v.held);
    if (!voice || channel.part.drums) return;
    if (channel.pedal) voice.held = true; else this.release(voice, time);
  }

  private release(voice: Voice, time: number, seconds?: number): void {
    if (voice.released) return;
    voice.released = true;
    voice.releasedAt = time;
    for (const release of voice.releases) {
      const length = seconds ?? release.seconds;
      release.gain.setTargetAtTime(0, Math.max(time, voice.start), length / 4);
    }
    const longest = seconds ?? Math.max(0, ...voice.releases.map(r => r.seconds));
    for (const source of voice.sources) source.stop(Math.max(time, voice.start) + longest * 2);
    if (voice.tone !== undefined && seconds === undefined) this.lift(voice, voice.tone, time);
  }

  /** What is heard when a key goes up */
  private lift({ channel, key, velocity = 0 }: Voice, tone: number, time: number): void {
    TONES[tone].forEach((layer, i) => {
      if (!layer.atRelease) return;
      const voice: Voice = { channel, key: -1, sources: [], releases: [], released: false, held: false, start: time };
      this.voices.push(voice);
      this.sound(voice, this.channels[channel], layer, tone, i, key, velocity, time, false);
      this.leave(voice);
    });
  }

  /** Whether the same breath or bow goes on from the note before to this one */
  private slurred(own: Voice): boolean {
    return this.voices.some(v => v !== own && v.channel === own.channel && v.tone === own.tone && v.key !== own.key && Math.abs(v.key - own.key) <= WIDEST_SLUR
      && v.start < own.start - CHORD && (v.releasedAt ?? Infinity) > own.start - GAP);
  }

  private keyDown(channel: Channel, key: number, velocity: number, time: number): void {
    if (this.voices.length >= MAX_VOICES) this.release(this.voices.find(v => v.released) ?? this.voices[0], time, 0.02);
    const voice: Voice = { channel: channel.part.number, key, sources: [], releases: [], released: false, held: false, start: time };
    this.voices.push(voice);
    const { drums, tone } = channel.part;
    if (drums) this.strike(voice, channel, key, velocity, time);
    else {
      Object.assign(voice, { tone, velocity });
      const slurred = this.slurred(voice);
      TONES[tone].forEach((layer, i) => { if (!layer.atRelease) this.sound(voice, channel, layer, tone, i, key, velocity, time, slurred); });
    }
    if (!voice.sources.length && !voice.waiting) this.voices.pop();
  }

  /** Play a sound now, or as soon as it has been computed; not at all when it is too late for that */
  private whenReady(voice: Voice, key: SoundKey, time: number, play: (sound: Sound, time: number) => AudioBufferSourceNode): void {
    const begin = (sound: Sound | null, at: number): void => {
      if (sound && this.voices.includes(voice)) {
        const source = play(sound, at);
        voice.sources.push(source);
        voice.playing = (voice.playing ?? 0) + 1;
        source.onended = () => { voice.playing!--; this.leave(voice); };
      } else this.leave(voice);
    };
    const found = this.sounds.find(key);
    if (found !== undefined) { begin(found, time); return; }
    voice.waiting = (voice.waiting ?? 0) + 1;
    this.sounds.request(key, true).then(sound => {
      const now = this.context.currentTime;
      voice.waiting!--;
      begin(voice.released || now > time + LATEST ? null : sound, Math.max(time, now));
    });
  }

  private leave(voice: Voice): void {
    if (!voice.playing && !voice.waiting) this.voices = this.voices.filter(v => v !== voice);
  }

  private strike(voice: Voice, channel: Channel, key: number, velocity: number, start: number): void {
    const { context } = this, { program } = channel.part, drum = findDrum(program, key);
    if (!drum) return;
    if (drum.group) for (const other of this.voices) if (other !== voice && other.group === drum.group) this.release(other, start, 0.03);
    voice.group = drum.group;
    this.whenReady(voice, soundOfDrum(program, key, velocity), start, ({ buffer }, time) => {
      const source = new AudioBufferSourceNode(context, { buffer, detune: uneven(UNEVEN_DRUM_CENTS) });
      const gain = new GainNode(context, { gain: drum.gain * (velocity / 127) ** 2 * 10 ** (uneven(UNEVEN_DRUM_DB) / 20) });
      source.connect(gain).connect(new StereoPannerNode(context, { pan: drum.pan })).connect(channel.input);
      source.start(time);
      voice.releases.push({ gain: gain.gain, seconds: 0.05 });
      return source;
    });
  }

  private sound(voice: Voice, channel: Channel, layer: Layer | RealLayer, tone: number, index: number, key: number, velocity: number, start: number, slurred: boolean): void {
    const { context } = this, { edits } = channel, pitch = key + (layer.semitones ?? 0);
    const formula = isReal(layer) ? null : layer, { delay = 0 } = layer;
    this.whenReady(voice, soundOfTone(tone, index, pitch, velocity), start + delay, ({ buffer, hz, loop, loopStart }, time) => {
      const source = new AudioBufferSourceNode(context, {
        buffer, loop, loopStart, loopEnd: buffer.duration, playbackRate: hz ? hzOf(pitch) / hz : 1, detune: (layer.cents ?? 0) + uneven(UNEVEN_CENTS),
      });
      channel.tune(source.detune);
      let last: AudioNode = source;

      // Modelled sounds are darker by themselves when they are played softly
      if (formula || edits[EDIT_CUTOFF] || edits[EDIT_RESONANCE]) {
        const base = formula ? (formula.cutoff ?? 11000) * 2 ** ((velocity - 100) / 50 + (pitch - 60) / 36) : 9000 * 2 ** ((velocity - 100) / 50);
        const cutoff = Math.min(18000, base * factor(edits[EDIT_CUTOFF]));
        const filter = new BiquadFilterNode(context, { type: 'lowpass', frequency: cutoff, Q: Math.max(0, (edits[EDIT_RESONANCE] ?? 0) / 4) });
        if (formula?.opens) {
          filter.frequency.setValueAtTime(cutoff * 2 ** -formula.opens, time);
          filter.frequency.setTargetAtTime(cutoff, time, (formula.opening ?? 0.1) / 2);
        }
        last = last.connect(filter);
      }

      const goesOn = slurred && !!layer.legato && loop, { attack = 0.002, release = 0.25, tremolo = 0, decay, sustain = 1, vibrato = 0 } = layer;
      const level = (layer.gain ?? 1) * 10 ** (((LEVELS[tone] ?? 0) + uneven(UNEVEN_DB)) / 20) * (velocity / 127) ** 2, rise = (goesOn ? SLUR : attack) * factor(edits[EDIT_ATTACK]);
      const envelope = new GainNode(context, { gain: 0 });
      envelope.gain.setValueAtTime(0, time);
      envelope.gain.linearRampToValueAtTime(level, time + rise);
      if (decay) envelope.gain.setTargetAtTime(level * sustain, time + rise, (decay * factor(edits[EDIT_DECAY])) / 3);
      last = last.connect(envelope);

      if (vibrato) {
        const depth = new GainNode(context, { gain: 0 });
        depth.gain.setValueAtTime(0, time + VIBRATO_DELAY);
        depth.gain.linearRampToValueAtTime(vibrato, time + VIBRATO_DELAY + 0.4);
        channel.vibrato.connect(depth).connect(source.detune);
      }
      if (tremolo) {
        const swing = new GainNode(context);
        channel.vibrato.connect(new GainNode(context, { gain: tremolo * 0.5 })).connect(swing.gain);
        last = last.connect(swing);
      }
      // The gain before may swing with the tremolo, so the key is released on a node of its own
      const off = new GainNode(context);
      last = last.connect(off);
      if (layer.pan) last = last.connect(new StereoPannerNode(context, { pan: layer.pan }));
      last.connect(channel.input);
      source.start(time, goesOn ? Math.min(AFTER_ATTACK, loopStart) : 0);
      voice.releases.push({ gain: off.gain, seconds: release * factor(edits[EDIT_RELEASE]) });
      return source;
    });
  }
}

/** A synthesizer for one player alone, with a volume of its own */
export function borrowSynth(context: AudioContext): { synth: MidiOutput; volume: AudioParam; giveBack: () => void } {
  const found = idle.findIndex(({ output }) => output.context === context);
  let one = idle.splice(found, found < 0 ? 0 : 1)[0];
  if (!one) {
    const output = new GainNode(context);
    output.connect(context.destination);
    one = { synth: new GsSynth(context, output), output };
  }
  const { synth, output } = one;
  return { synth, volume: output.gain, giveBack: () => { synth.silence(); idle.push({ synth, output }); } };
}
const idle: { synth: GsSynth; output: GainNode }[] = [];

const synths = new WeakMap<AudioContext, GsSynth>();

/** The synthesizer that plays through an audio context; null when there is none */
export function getMidiSynth(context: AudioContext | undefined): MidiOutput | null {
  if (!context) return null;
  let synth = synths.get(context);
  if (!synth) synths.set(context, synth = new GsSynth(context));
  return synth;
}
