import type { Emulator, Win32Dll } from '../emulator';
import type { MmTimers } from './mm-timer';
import * as mm from './winmm-constants';
import { notify, readFormat, registerErrorText, registerText, writeCaps, writePosition, type Listener, type SampleFormat } from './winmm-shared';

const CAPTURE_FRAMES = 4096;
/** Browsers deliver very low levels */
const MICROPHONE_GAIN = 20;

/** One open input. Buffers are filled one after the other while it records */
class WaveInput {
  buffers: number[] = [];
  private recording = false;
  private stream: MediaStream | null = null;
  private nodes: AudioNode[] = [];
  private frames = 0;
  /** Where the next sample of the program lies, in samples of the browser after the last one */
  private phase = 0;
  private previous = 0;

  constructor(private readonly emu: Emulator, readonly format: SampleFormat, readonly listener: Listener, private readonly onDone: (header: number) => void) {}

  get position(): number { return this.frames; }

  start(): void {
    const { emu, format } = this, ctx = emu.audioContext;
    if (this.recording || !ctx) return;
    this.recording = true;
    // Without permission nothing arrives
    navigator.mediaDevices?.getUserMedia({ audio: { channelCount: { ideal: format.channels } } }).then(stream => {
      if (!this.recording) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      const source = ctx.createMediaStreamSource(stream), gain = new GainNode(ctx, { gain: MICROPHONE_GAIN }), capture = ctx.createScriptProcessor(CAPTURE_FRAMES, 1, 1);
      capture.onaudioprocess = ({ inputBuffer }) => { if (this.recording) this.take(inputBuffer.getChannelData(0), ctx.sampleRate); };
      source.connect(gain).connect(capture).connect(ctx.destination); // it only runs when it is connected
      this.nodes = [source, gain, capture];
    }, () => { this.recording = false; });
  }

  /** The buffer that is being filled is given back with what it holds */
  stop(): void {
    const running = this.recording;
    this.halt();
    if (running && this.buffers.length) this.giveBack();
  }

  reset(): void {
    this.halt();
    while (this.buffers.length) this.giveBack();
    this.frames = 0;
  }

  close(): void { this.halt(); }

  private halt(): void {
    this.recording = false;
    for (const node of this.nodes) node.disconnect();
    this.stream?.getTracks().forEach(track => track.stop());
    this.nodes = [];
    this.stream = null;
  }

  private giveBack(): void {
    const header = this.buffers.shift()!, { memory } = this.emu, at = header + mm.HDR_FLAGS;
    memory.writeU32(at, memory.readU32(at) & ~mm.WHDR_INQUEUE | mm.HDR_DONE);
    this.onDone(header);
  }

  private take(input: Float32Array, rate: number): void {
    const step = rate / this.format.rate;
    let at = this.phase;
    for (; at < input.length; at += step) {
      const i = Math.floor(at), before = i ? input[i - 1] : this.previous;
      this.put(before + (input[i] - before) * (at - i));
    }
    this.phase = at - input.length;
    this.previous = input[input.length - 1];
  }

  private put(sample: number): void {
    const { emu: { memory }, format: { tag, channels, bits, frameBytes } } = this, header = this.buffers[0];
    if (!header) return;
    const recorded = memory.readU32(header + mm.HDR_RECORDED), at = memory.readU32(header + mm.HDR_DATA) + recorded;
    const value = Math.max(-1, Math.min(1, sample)), bytes = bits / 8, scaled = Math.round(value * (2 ** (bits - 1) - 1)) + (bits === 8 ? 0x80 : 0);
    if (tag === mm.WAVE_FORMAT_IEEE_FLOAT) single[0] = value; else whole[0] = scaled;
    for (let channel = 0; channel < channels; channel++) for (let i = 0; i < bytes; i++) memory.writeU8(at + channel * bytes + i, scratch[i]);
    memory.writeU32(header + mm.HDR_RECORDED, recorded + frameBytes);
    this.frames++;
    if (recorded + 2 * frameBytes > memory.readU32(header + mm.HDR_LENGTH)) this.giveBack();
  }
}
const single = new Float32Array(1), whole = new Int32Array(single.buffer), scratch = new Uint8Array(single.buffer);

/** The microphone of the browser */
export function registerWaveIn(emu: Emulator, winmm: Win32Dll, timers: MmTimers): void {
  const { memory } = emu;
  const isDevice = (id: number) => id === 0 || id === mm.WAVE_MAPPER;
  const input = () => { const found = emu.handles.get(emu.readArg(0)); return found instanceof WaveInput ? found : null; };
  const withInput = (name: string, args: number, handler: (device: WaveInput, handle: number) => number | void) => winmm.register(name, args, () => {
    const device = input();
    return device ? handler(device, emu.readArg(0)) ?? mm.MMSYSERR_NOERROR : mm.MMSYSERR_INVALHANDLE;
  });

  winmm.register('waveInGetNumDevs', 0, () => 1);
  registerText(emu, winmm, 'waveInGetDevCaps', 3, (write, wide) => { // (device, caps, size)
    if (!isDevice(emu.readArg(0)) && !input()) return mm.MMSYSERR_BADDEVICEID;
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    const rest = writeCaps(emu, emu.readArg(1), 'Microphone', write, wide);
    memory.writeU32(rest, mm.ALL_WAVE_FORMATS);
    memory.writeU32(rest + 4, 2); // channels
    return mm.MMSYSERR_NOERROR;
  });
  registerErrorText(emu, winmm, 'waveInGetErrorText');

  winmm.register('waveInOpen', 6, () => { // (handle, device, format, callback, instance, flags)
    const [result, id, formatAt, callback, instance, flags] = [0, 1, 2, 3, 4, 5].map(i => emu.readArg(i)), query = flags & mm.WAVE_FORMAT_QUERY;
    if (!isDevice(id)) return mm.MMSYSERR_BADDEVICEID;
    if (!formatAt || (!result && !query)) return mm.MMSYSERR_INVALPARAM;
    const format = readFormat(emu, formatAt);
    if (!format) return mm.WAVERR_BADFORMAT;
    if (query) return mm.MMSYSERR_NOERROR;
    const device = new WaveInput(emu, format, { callback, instance, flags }, header => notify(emu, timers, device.listener, mm.MM_WIM_DATA, handle, header));
    const handle = emu.handles.alloc('wavein', device);
    memory.writeU32(result, handle);
    notify(emu, timers, device.listener, mm.MM_WIM_OPEN, handle, 0);
    return mm.MMSYSERR_NOERROR;
  });
  withInput('waveInClose', 1, (device, handle) => {
    if (device.buffers.length) return mm.WAVERR_STILLPLAYING;
    device.close();
    emu.handles.free(handle);
    notify(emu, timers, device.listener, mm.MM_WIM_CLOSE, handle, 0);
  });

  withInput('waveInPrepareHeader', 3, () => {
    const at = emu.readArg(1) + mm.HDR_FLAGS;
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    memory.writeU32(at, memory.readU32(at) & ~mm.HDR_DONE | mm.HDR_PREPARED);
  });
  withInput('waveInUnprepareHeader', 3, () => {
    const at = emu.readArg(1) + mm.HDR_FLAGS;
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    if (memory.readU32(at) & mm.WHDR_INQUEUE) return mm.WAVERR_STILLPLAYING;
    memory.writeU32(at, memory.readU32(at) & ~mm.HDR_PREPARED | mm.HDR_DONE);
  });
  withInput('waveInAddBuffer', 3, device => {
    const header = emu.readArg(1), flags = header ? memory.readU32(header + mm.HDR_FLAGS) : 0;
    if (!header) return mm.MMSYSERR_INVALPARAM;
    if (!(flags & mm.HDR_PREPARED)) return mm.WAVERR_UNPREPARED;
    if (flags & mm.WHDR_INQUEUE) return mm.WAVERR_STILLPLAYING;
    memory.writeU32(header + mm.HDR_FLAGS, flags & ~mm.HDR_DONE | mm.WHDR_INQUEUE);
    memory.writeU32(header + mm.HDR_RECORDED, 0);
    device.buffers.push(header);
  });

  withInput('waveInStart', 1, device => device.start());
  withInput('waveInStop', 1, device => device.stop());
  withInput('waveInReset', 1, device => device.reset());
  withInput('waveInGetPosition', 3, ({ position, format }) => {
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    writePosition(emu, emu.readArg(1), [[mm.TIME_BYTES, position * format.frameBytes], [mm.TIME_SAMPLES, position], [mm.TIME_MS, position * 1000 / format.rate]]);
  });
  withInput('waveInGetID', 2, () => {
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    memory.writeU32(emu.readArg(1), 0);
  });
  winmm.register('waveInMessage', 4, () => mm.MMSYSERR_NOTSUPPORTED);
}
