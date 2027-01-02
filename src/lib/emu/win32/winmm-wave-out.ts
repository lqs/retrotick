import type { Emulator, Win32Dll } from '../emulator';
import type { MmTimers } from './mm-timer';
import * as mm from './winmm-constants';
import { decodeSamples, notify, readFormat, registerErrorText, registerText, volumePair, writeCaps, writePosition, type Listener, type SampleFormat } from './winmm-shared';

const WAVECAPS_VOLUME = 0x0004, WAVECAPS_LRVOLUME = 0x0008, WAVECAPS_SAMPLEACCURATE = 0x0020;
const NORMAL_RATE = 0x10000;
const START_DELAY = 0.01;
/** Blocks are given to the browser this far ahead, in seconds */
const AHEAD = 2;

interface Block { header: number; samples: Float32Array<ArrayBuffer>[]; frames: number }
/** Blocks that are played one or more times */
interface Section { blocks: Block[]; loops: number; next: number }
/** A block, or what is left of it, on its way to the speakers */
interface Piece { block: Block; from: number; start: number; end: number; stop: () => void }

/** One open output. Times are in seconds of the audio clock */
export class WaveOutput {
  private waiting: Section[] = [];
  private loop: Block[] | null = null;
  private pieces: Piece[] = [];
  private playedFrames = 0;
  private paused = false;
  /** Of the loop that is being written */
  private loops = 1;
  private readonly input: GainNode | null = null;
  private readonly sides: GainNode[] = [];

  constructor(private readonly ctx: AudioContext | undefined, readonly format: SampleFormat, readonly listener: Listener, private readonly onDone: (header: number) => void) {
    if (!ctx) return;
    const splitter = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 }), merger = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
    this.input = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit' });
    this.input.connect(splitter);
    for (const side of [0, 1]) {
      const gain = new GainNode(ctx);
      splitter.connect(gain, side).connect(merger, 0, side);
      this.sides.push(gain);
    }
    merger.connect(ctx.destination);
  }

  get busy(): boolean { return this.pieces.length > 0 || this.waiting.length > 0 || !!this.loop; }

  setVolume(volume: number): void { volumePair(volume).forEach((gain, side) => { if (this.sides[side]) this.sides[side].gain.value = gain; }); }

  write(header: number, flags: number, loops: number, bytes: Uint8Array): void {
    const samples = decodeSamples(bytes, this.format), block = { header, samples, frames: samples[0].length };
    if (flags & mm.WHDR_BEGINLOOP) this.loop = [];
    if (this.loop) {
      this.loop.push(block);
      if (flags & mm.WHDR_BEGINLOOP) this.loops = Math.max(1, loops);
      if (!(flags & mm.WHDR_ENDLOOP)) return;
      this.waiting.push({ blocks: this.loop, loops: this.loops, next: 0 });
      this.loop = null;
    } else {
      this.waiting.push({ blocks: [block], loops: 1, next: 0 });
    }
    this.fill();
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    const now = this.now();
    for (const piece of this.pieces) {
      piece.stop();
      const passed = Math.min(piece.block.frames - piece.from, Math.max(0, Math.round((now - piece.start) * this.format.rate)));
      this.playedFrames += passed;
      piece.from += passed;
    }
  }

  restart(): void {
    if (!this.paused) return;
    this.paused = false;
    const pieces = this.pieces;
    this.pieces = [];
    for (const { block, from } of pieces) this.play(block, from);
    this.fill();
  }

  /** Ends a loop after the pass that is playing */
  breakLoop(): void {
    const section = this.waiting[0];
    if (!section || section.loops <= 1) return;
    section.loops = 1;
    for (const block of section.blocks) if (!this.comesAgain(block)) this.onDone(block.header);
  }

  private comesAgain(block: Block): boolean {
    return this.pieces.some(piece => piece.block === block)
      || this.waiting.some(({ blocks, loops, next }) => blocks.includes(block) && (loops > 1 || blocks.indexOf(block) >= next));
  }

  /** Gives back everything; the position starts at zero again */
  reset(): void {
    const left = new Set([...this.pieces.map(({ block }) => block), ...this.waiting.flatMap(({ blocks }) => blocks), ...this.loop ?? []]);
    for (const piece of this.pieces) piece.stop();
    this.pieces = [];
    this.waiting = [];
    this.loop = null;
    this.playedFrames = 0;
    this.paused = false;
    for (const { header } of left) this.onDone(header);
  }

  close(): void {
    for (const piece of this.pieces) piece.stop();
    this.pieces = [];
    this.waiting = [];
    this.input?.disconnect();
    for (const side of this.sides) side.disconnect();
  }

  get position(): number {
    if (this.paused) return this.playedFrames;
    const now = this.now(), { rate } = this.format;
    return this.pieces.reduce((sum, { start, end }) => sum + Math.max(0, Math.min(now, end) - start) * rate, this.playedFrames);
  }

  private get lastEnd(): number { return this.pieces[this.pieces.length - 1]?.end ?? 0; }
  private now(): number { return this.ctx ? this.ctx.currentTime : performance.now() / 1000; }

  private fill(): void {
    while (!this.paused && this.waiting.length && (this.lastEnd) < this.now() + AHEAD) {
      const section = this.waiting[0], block = section.blocks[section.next++];
      this.play(block, 0);
      if (section.next < section.blocks.length) continue;
      section.next = 0;
      if (--section.loops <= 0) this.waiting.shift();
    }
  }

  private play(block: Block, from: number): void {
    const { ctx, format } = this, start = Math.max(this.lastEnd, this.now() + (this.pieces.length ? 0 : START_DELAY)), end = start + (block.frames - from) / format.rate;
    const piece: Piece = { block, from, start, end, stop: () => {} }, over = () => this.finish(piece);
    this.pieces.push(piece);
    if (ctx && this.input && block.frames > from) {
      const buffer = ctx.createBuffer(format.channels, block.frames, format.rate);
      block.samples.forEach((samples, channel) => buffer.copyToChannel(samples, channel));
      // Firefox takes the samples as they are when the source gets the buffer
      const source = new AudioBufferSourceNode(ctx, { buffer });
      source.connect(this.input);
      source.onended = over;
      source.start(start, from / format.rate);
      piece.stop = () => { source.onended = null; source.stop(); source.disconnect(); };
    } else {
      const timer = setTimeout(over, (end - this.now()) * 1000);
      piece.stop = () => clearTimeout(timer);
    }
  }

  private finish(piece: Piece): void {
    this.pieces.splice(this.pieces.indexOf(piece), 1);
    this.playedFrames += piece.block.frames - piece.from;
    this.fill();
    if (!this.comesAgain(piece.block)) this.onDone(piece.block.header);
  }
}

/** The one device for sound that programs compute */
export function registerWaveOut(emu: Emulator, winmm: Win32Dll, timers: MmTimers): void {
  const { memory } = emu;
  let volume = 0xFFFFFFFF;
  const output = (arg = 0) => { const found = emu.handles.get(emu.readArg(arg)); return found instanceof WaveOutput ? found : null; };
  const isDevice = (id: number) => id === 0 || id === mm.WAVE_MAPPER;
  const withOutput = (name: string, args: number, handler: (device: WaveOutput, handle: number) => number | void) => winmm.register(name, args, () => {
    const device = output();
    return device ? handler(device, emu.readArg(0)) ?? mm.MMSYSERR_NOERROR : mm.MMSYSERR_INVALHANDLE;
  });

  winmm.register('waveOutGetNumDevs', 0, () => 1);
  registerText(emu, winmm, 'waveOutGetDevCaps', 3, (write, wide) => { // (device, caps, size)
    if (!isDevice(emu.readArg(0)) && !output()) return mm.MMSYSERR_BADDEVICEID;
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    const rest = writeCaps(emu, emu.readArg(1), 'Wave Audio', write, wide);
    memory.writeU32(rest, mm.ALL_WAVE_FORMATS);
    memory.writeU32(rest + 4, 2); // channels
    memory.writeU32(rest + 8, WAVECAPS_VOLUME | WAVECAPS_LRVOLUME | WAVECAPS_SAMPLEACCURATE);
    return mm.MMSYSERR_NOERROR;
  });
  registerErrorText(emu, winmm, 'waveOutGetErrorText');

  winmm.register('waveOutOpen', 6, () => { // (handle, device, format, callback, instance, flags)
    const [result, id, formatAt, callback, instance, flags] = [0, 1, 2, 3, 4, 5].map(i => emu.readArg(i)), query = flags & mm.WAVE_FORMAT_QUERY;
    if (!isDevice(id)) return mm.MMSYSERR_BADDEVICEID;
    if (!formatAt || (!result && !query)) return mm.MMSYSERR_INVALPARAM;
    const format = readFormat(emu, formatAt);
    if (!format) return mm.WAVERR_BADFORMAT;
    if (query) return mm.MMSYSERR_NOERROR;
    if (emu.audioContext?.state === 'suspended') void emu.audioContext.resume();
    const device = new WaveOutput(emu.audioContext, format, { callback, instance, flags }, header => {
      memory.writeU32(header + mm.HDR_FLAGS, memory.readU32(header + mm.HDR_FLAGS) & ~mm.WHDR_INQUEUE | mm.HDR_DONE);
      notify(emu, timers, device.listener, mm.MM_WOM_DONE, handle, header);
    });
    device.setVolume(volume);
    const handle = emu.handles.alloc('waveout', device);
    memory.writeU32(result, handle);
    notify(emu, timers, device.listener, mm.MM_WOM_OPEN, handle, 0);
    return mm.MMSYSERR_NOERROR;
  });
  withOutput('waveOutClose', 1, (device, handle) => {
    if (device.busy) return mm.WAVERR_STILLPLAYING;
    device.close();
    emu.handles.free(handle);
    notify(emu, timers, device.listener, mm.MM_WOM_CLOSE, handle, 0);
  });

  withOutput('waveOutPrepareHeader', 3, () => {
    const at = emu.readArg(1) + mm.HDR_FLAGS;
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    memory.writeU32(at, memory.readU32(at) & ~mm.HDR_DONE | mm.HDR_PREPARED);
  });
  withOutput('waveOutUnprepareHeader', 3, () => {
    const at = emu.readArg(1) + mm.HDR_FLAGS;
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    if (memory.readU32(at) & mm.WHDR_INQUEUE) return mm.WAVERR_STILLPLAYING;
    memory.writeU32(at, memory.readU32(at) & ~mm.HDR_PREPARED | mm.HDR_DONE);
  });
  withOutput('waveOutWrite', 3, device => {
    const header = emu.readArg(1), flags = header ? memory.readU32(header + mm.HDR_FLAGS) : 0;
    if (!header) return mm.MMSYSERR_INVALPARAM;
    if (!(flags & mm.HDR_PREPARED)) return mm.WAVERR_UNPREPARED;
    if (flags & mm.WHDR_INQUEUE) return mm.WAVERR_STILLPLAYING;
    memory.writeU32(header + mm.HDR_FLAGS, flags & ~mm.HDR_DONE | mm.WHDR_INQUEUE);
    device.write(header, flags, memory.readU32(header + mm.HDR_LOOPS), memory.slice(memory.readU32(header), memory.readU32(header + mm.HDR_LENGTH)));
  });

  withOutput('waveOutPause', 1, device => device.pause());
  withOutput('waveOutRestart', 1, device => device.restart());
  withOutput('waveOutReset', 1, device => device.reset());
  withOutput('waveOutBreakLoop', 1, device => device.breakLoop());
  withOutput('waveOutGetPosition', 3, device => {
    const { position, format } = device;
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    writePosition(emu, emu.readArg(1), [[mm.TIME_BYTES, Math.floor(position) * format.frameBytes], [mm.TIME_SAMPLES, position], [mm.TIME_MS, position * 1000 / format.rate]]);
  });
  withOutput('waveOutGetID', 2, () => {
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    memory.writeU32(emu.readArg(1), 0);
  });

  // The volume belongs to the device; a handle stands for its device
  winmm.register('waveOutGetVolume', 2, () => {
    if (!isDevice(emu.readArg(0)) && !output()) return mm.MMSYSERR_INVALHANDLE;
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    memory.writeU32(emu.readArg(1), volume);
    return mm.MMSYSERR_NOERROR;
  });
  winmm.register('waveOutSetVolume', 2, () => {
    if (!isDevice(emu.readArg(0)) && !output()) return mm.MMSYSERR_INVALHANDLE;
    volume = emu.readArg(1);
    for (const [, device] of emu.handles.findByType<WaveOutput>('waveout')) device.setVolume(volume);
    return mm.MMSYSERR_NOERROR;
  });

  for (const name of ['Pitch', 'PlaybackRate']) {
    withOutput(`waveOutGet${name}`, 2, () => {
      if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
      memory.writeU32(emu.readArg(1), NORMAL_RATE);
      return mm.MMSYSERR_NOTSUPPORTED;
    });
    withOutput(`waveOutSet${name}`, 2, () => mm.MMSYSERR_NOTSUPPORTED);
  }
  winmm.register('waveOutMessage', 4, () => mm.MMSYSERR_NOTSUPPORTED);
}
