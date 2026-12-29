import { findDrum, type Drum } from './drums';
import { createChorus, createReverb } from './effects';
import { LEVELS, TONES, type Layer } from './tones';
import { RATE, type Wave } from './waves';

const CHANNELS = 16, DRUM_CHANNEL = 9, MAX_VOICES = 96;
/** One computed sound serves this many keys */
const KEYS_PER_WAVE = 4;
const VOLUME = 0.75;
const VIBRATO_HZ = 5.6, VIBRATO_DELAY = 0.35;

/** Something that MIDI messages can be sent to */
export interface MidiOutput {
  /** Send a message that takes effect after `delayMs` */
  send(data: number[], delayMs: number): void;
  silence(): void;
}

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
  group?: number;
}

/** A part, with the controllers as GS sets them at the start */
class Channel {
  readonly input: GainNode;
  readonly bend: ConstantSourceNode;
  private readonly wheel: GainNode;
  private readonly panner: StereoPannerNode;
  private readonly reverb: GainNode;
  private readonly chorus: GainNode;
  program = 0;
  drums = false;
  pedal = false;
  /** Changes of the filter, envelope and vibrato (NRPN), -64 to 63 */
  edits: Record<number, number> = {};
  private values: Record<number, number> = {};
  private bendValue = 0;
  private bendRange = 2;
  private tuning = 0;
  private parameter: [kind: 'rpn' | 'nrpn', msb: number, lsb: number] = ['rpn', 127, 127];

  constructor(context: BaseAudioContext, readonly number: number, dry: AudioNode, reverb: AudioNode, chorus: AudioNode, readonly vibrato: AudioNode) {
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
    this.program = 0;
    this.drums = this.number === DRUM_CHANNEL;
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

const buffers = new Map<Layer | Drum, Map<number, { buffer: AudioBuffer; hz: number; loop: boolean }>>();

function bufferOf(source: Layer | Drum, zone: number, compute: () => Wave): { buffer: AudioBuffer; hz: number; loop: boolean } {
  let zones = buffers.get(source);
  if (!zones) buffers.set(source, zones = new Map());
  let found = zones.get(zone);
  if (!found) {
    const { data, hz, loop } = compute(), buffer = new AudioBuffer({ length: data.length, sampleRate: RATE });
    buffer.getChannelData(0).set(data);
    zones.set(zone, found = { buffer, hz, loop });
  }
  return found;
}

const hzOf = (key: number): number => 440 * 2 ** ((key - 69) / 12);

/** A General MIDI and GS synthesizer, whose sounds are computed when they are first played */
export class GsSynth implements MidiOutput {
  private readonly dry: GainNode;
  private readonly channels: Channel[];
  private voices: Voice[] = [];

  constructor(private readonly context: BaseAudioContext) {
    this.dry = new GainNode(context, { gain: VOLUME });
    // Keeps loud passages from clipping
    const limiter = new DynamicsCompressorNode(context, { threshold: -8, knee: 6, ratio: 12, attack: 0.002, release: 0.15 });
    this.dry.connect(limiter).connect(context.destination);
    const reverb = createReverb(context, this.dry), chorus = createChorus(context, this.dry);
    const vibrato = new OscillatorNode(context, { frequency: VIBRATO_HZ });
    vibrato.start();
    this.channels = Array.from({ length: CHANNELS }, (_, i) => new Channel(context, i, this.dry, reverb, chorus, vibrato));
  }

  send(data: number[], delayMs: number): void {
    const time = this.context.currentTime + Math.max(0, delayMs) / 1000, [status, first, second] = data;
    if (status >= 0xF0) { this.system(data, time); return; }
    const channel = this.channels[status & 0xF];
    switch (status & 0xF0) {
      case 0x80: this.keyUp(channel, first, time); break;
      case 0x90: if (second) this.keyDown(channel, first, second, time); else this.keyUp(channel, first, time); break;
      case 0xB0: this.controller(channel, first, second, time); break;
      case 0xC0: channel.program = first; break;
      case 0xE0: channel.setBend((first + second * 128 - 8192) / 8192, time); break;
    }
  }

  silence(): void {
    for (const { sources } of this.voices) for (const source of sources) source.stop();
    this.voices = [];
  }

  private system(data: number[], time: number): void {
    const message = data.map(byte => byte.toString(16).padStart(2, '0')).join(' ');
    // GM on, GM2 on and GS reset
    if (/^f0 7e .. 09 0[13] f7/.test(message) || /^f0 41 .. 42 12 40 00 7f 00/.test(message)) {
      for (const channel of this.channels) channel.reset(time);
    } else if (/^f0 7f .. 04 01/.test(message)) {
      this.dry.gain.setValueAtTime(VOLUME * (data[6] / 127) ** 2, time);
    } else if (/^f0 41 .. 42 12 40 1. 15/.test(message)) { // use a part for rhythm
      const part = data[6] & 0xF;
      this.channels[part === 0 ? DRUM_CHANNEL : part <= DRUM_CHANNEL ? part - 1 : part].drums = data[8] > 0;
    }
  }

  private controller(channel: Channel, controller: number, value: number, time: number): void {
    const voices = this.voices.filter(v => v.channel === channel.number);
    if (controller === 121) channel.resetControllers(time);
    else if (controller === 120) for (const voice of voices) this.release(voice, time, 0.01);
    else if (controller >= 123) for (const voice of voices) this.release(voice, time);
    else channel.control(controller, value, time);
    if (!channel.pedal) for (const voice of voices) if (voice.held) this.release(voice, time);
  }

  private keyUp(channel: Channel, key: number, time: number): void {
    const voice = this.voices.find(v => v.channel === channel.number && v.key === key && !v.released && !v.held);
    if (!voice || channel.drums) return;
    if (channel.pedal) voice.held = true; else this.release(voice, time);
  }

  private release(voice: Voice, time: number, seconds?: number): void {
    if (voice.released) return;
    voice.released = true;
    for (const release of voice.releases) {
      const length = seconds ?? release.seconds;
      release.gain.setTargetAtTime(0, Math.max(time, voice.start), length / 4);
    }
    const longest = seconds ?? Math.max(...voice.releases.map(r => r.seconds));
    for (const source of voice.sources) source.stop(Math.max(time, voice.start) + longest * 2);
  }

  private keyDown(channel: Channel, key: number, velocity: number, time: number): void {
    if (this.voices.length >= MAX_VOICES) this.release(this.voices.find(v => v.released) ?? this.voices[0], time, 0.02);
    const voice: Voice = { channel: channel.number, key, sources: [], releases: [], released: false, held: false, start: time };
    if (channel.drums) this.strike(voice, channel, key, velocity, time);
    else for (const layer of TONES[channel.program]) this.sound(voice, channel, layer, key, velocity, time);
    if (!voice.sources.length) return;
    this.voices.push(voice);
    let playing = voice.sources.length;
    for (const source of voice.sources) source.onended = () => { if (!--playing) this.voices = this.voices.filter(v => v !== voice); };
  }

  private strike(voice: Voice, channel: Channel, key: number, velocity: number, time: number): void {
    const { context } = this, drum = findDrum(channel.program, key);
    if (!drum) return;
    if (drum.group) for (const other of this.voices) if (other.group === drum.group) this.release(other, time, 0.03);
    voice.group = drum.group;
    const source = new AudioBufferSourceNode(context, { buffer: bufferOf(drum, key, drum.wave).buffer });
    const gain = new GainNode(context, { gain: drum.gain * (velocity / 127) ** 2 });
    source.connect(gain).connect(new StereoPannerNode(context, { pan: drum.pan })).connect(channel.input);
    source.start(time);
    voice.sources.push(source);
    voice.releases.push({ gain: gain.gain, seconds: 0.05 });
  }

  private sound(voice: Voice, channel: Channel, layer: Layer, key: number, velocity: number, at: number): void {
    const { context } = this, { edits } = channel, time = at + (layer.delay ?? 0);
    const pitch = key + (layer.semitones ?? 0), zone = Math.round(pitch / KEYS_PER_WAVE) * KEYS_PER_WAVE;
    const { buffer, hz, loop } = bufferOf(layer, zone, () => layer.wave(hzOf(zone)));
    const source = new AudioBufferSourceNode(context, { buffer, loop, playbackRate: hz ? hzOf(pitch) / hz : 1, detune: layer.cents ?? 0 });
    channel.tune(source.detune);

    // Softer notes are darker, as they are on real instruments
    const cutoff = Math.min(15000, (layer.cutoff ?? 11000) * 2 ** ((velocity - 100) / 50 + (pitch - 60) / 36) * factor(edits[EDIT_CUTOFF]));
    const filter = new BiquadFilterNode(context, { type: 'lowpass', frequency: cutoff, Q: Math.max(0, (edits[EDIT_RESONANCE] ?? 0) / 4) });
    if (layer.opens) {
      filter.frequency.setValueAtTime(cutoff * 2 ** -layer.opens, time);
      filter.frequency.setTargetAtTime(cutoff, time, (layer.opening ?? 0.1) / 2);
    }

    const { attack = 0.002, decay, sustain = 1, release = 0.25, vibrato = 0, tremolo = 0 } = layer;
    const level = (layer.gain ?? 1) * 10 ** ((LEVELS[channel.program] ?? 0) / 20) * (velocity / 127) ** 2, rise = attack * factor(edits[EDIT_ATTACK]);
    const envelope = new GainNode(context, { gain: 0 }), off = new GainNode(context);
    envelope.gain.setValueAtTime(0, time);
    envelope.gain.linearRampToValueAtTime(level, time + rise);
    if (decay) envelope.gain.setTargetAtTime(level * sustain, time + rise, (decay * factor(edits[EDIT_DECAY])) / 3);

    if (vibrato) {
      const depth = new GainNode(context, { gain: 0 });
      depth.gain.setValueAtTime(0, time + VIBRATO_DELAY);
      depth.gain.linearRampToValueAtTime(vibrato, time + VIBRATO_DELAY + 0.4);
      channel.vibrato.connect(depth).connect(source.detune);
    }
    if (tremolo) channel.vibrato.connect(new GainNode(context, { gain: tremolo * 0.5 })).connect(off.gain);

    source.connect(filter).connect(envelope).connect(off);
    // `off` may swing with the tremolo, so the key is released on a node of its own
    const last = new GainNode(context);
    off.connect(last);
    if (layer.pan) last.connect(new StereoPannerNode(context, { pan: layer.pan })).connect(channel.input); else last.connect(channel.input);
    source.start(time);
    voice.sources.push(source);
    voice.releases.push({ gain: last.gain, seconds: release * factor(edits[EDIT_RELEASE]) });
  }
}

const synths = new WeakMap<AudioContext, GsSynth>();

/** The synthesizer that plays through an audio context; null when there is none */
export function getMidiSynth(context: AudioContext | undefined): MidiOutput | null {
  if (!context) return null;
  let synth = synths.get(context);
  if (!synth) synths.set(context, synth = new GsSynth(context));
  return synth;
}
