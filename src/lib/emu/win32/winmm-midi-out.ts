import { borrowSynth, type MidiOutput } from '../../midi/synth';
import type { Emulator, Win32Dll } from '../emulator';
import type { MmTimers } from './mm-timer';
import * as mm from './winmm-constants';
import { notify, registerErrorText, registerText, volumePair, writeCaps, type Listener } from './winmm-shared';

const MOD_SWSYNTH = 7, MIDICAPS_VOLUME = 1, MIDICAPS_STREAM = 8, VOICES = 128, ALL_CHANNELS = 0xFFFF;
const SYSTEM_EXCLUSIVE = 0xF0, PROGRAM_CHANGE = 0xC0, CHANNEL_PRESSURE = 0xD0;

/** One open synthesizer */
export class MidiOut {
  private readonly lent: ReturnType<typeof borrowSynth> | null;
  constructor(emu: Emulator, readonly listener: Listener) {
    if (emu.audioContext?.state === 'suspended') void emu.audioContext.resume();
    this.lent = emu.audioContext ? borrowSynth(emu.audioContext) : null;
  }
  get synth(): MidiOutput | undefined { return this.lent?.synth; }
  setVolume(volume: number): void { if (this.lent) this.lent.volume.value = Math.max(...volumePair(volume)); }
  /** A message packed into 32 bits */
  sendShort(message: number, delayMs: number): void {
    const status = message & 0xFF, kind = status & 0xF0;
    if (status < 0x80) return; // running status is not for this function
    const data = [status, message >>> 8 & 0x7F, message >>> 16 & 0x7F];
    this.synth?.send(kind === PROGRAM_CHANGE || kind === CHANNEL_PRESSURE ? data.slice(0, 2) : data, delayMs);
  }
  sendLong(bytes: Uint8Array, delayMs: number): void { if (bytes[0] === SYSTEM_EXCLUSIVE) this.synth?.send([...bytes], delayMs); }
  reset(): void { this.synth?.silence(); }
  close(): void { this.lent?.giveBack(); }
}

/** The synthesizer as a MIDI device */
export function registerMidiOut(emu: Emulator, winmm: Win32Dll, timers: MmTimers): void {
  const { memory } = emu;
  let volume = 0xFFFFFFFF;
  const isDevice = (id: number) => id === 0 || id === mm.WAVE_MAPPER;
  const output = () => { const found = emu.handles.get(emu.readArg(0)); return found instanceof MidiOut ? found : null; };
  const withOutput = (name: string, args: number, handler: (device: MidiOut, handle: number) => number | void) => winmm.register(name, args, () => {
    const device = output();
    return device ? handler(device, emu.readArg(0)) ?? mm.MMSYSERR_NOERROR : mm.MMSYSERR_INVALHANDLE;
  });

  winmm.register('midiOutGetNumDevs', 0, () => 1);
  registerText(emu, winmm, 'midiOutGetDevCaps', 3, (write, wide) => { // (device, caps, size)
    if (!isDevice(emu.readArg(0)) && !output()) return mm.MMSYSERR_BADDEVICEID;
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    const rest = writeCaps(emu, emu.readArg(1), 'Software Synthesizer', write, wide);
    [MOD_SWSYNTH, VOICES, VOICES, ALL_CHANNELS].forEach((value, i) => memory.writeU16(rest + 2 * i, value));
    memory.writeU32(rest + 8, MIDICAPS_VOLUME | MIDICAPS_STREAM);
    return mm.MMSYSERR_NOERROR;
  });
  registerErrorText(emu, winmm, 'midiOutGetErrorText');

  winmm.register('midiOutOpen', 5, () => { // (handle, device, callback, instance, flags)
    const [result, id, callback, instance, flags] = [0, 1, 2, 3, 4].map(i => emu.readArg(i));
    if (!isDevice(id)) return mm.MMSYSERR_BADDEVICEID;
    if (!result) return mm.MMSYSERR_INVALPARAM;
    const device = new MidiOut(emu, { callback, instance, flags }), handle = emu.handles.alloc('midiout', device);
    device.setVolume(volume);
    memory.writeU32(result, handle);
    notify(emu, timers, device.listener, mm.MM_MOM_OPEN, handle, 0);
    return mm.MMSYSERR_NOERROR;
  });
  withOutput('midiOutClose', 1, (device, handle) => {
    device.close();
    emu.handles.free(handle);
    notify(emu, timers, device.listener, mm.MM_MOM_CLOSE, handle, 0);
  });
  withOutput('midiOutReset', 1, device => device.reset());
  withOutput('midiOutShortMsg', 2, device => device.sendShort(emu.readArg(1), 0));
  withOutput('midiOutLongMsg', 3, (device, handle) => {
    const header = emu.readArg(1), at = header + mm.HDR_FLAGS;
    if (!header) return mm.MMSYSERR_INVALPARAM;
    if (!(memory.readU32(at) & mm.HDR_PREPARED)) return mm.MIDIERR_UNPREPARED;
    device.sendLong(memory.slice(memory.readU32(header), memory.readU32(header + mm.HDR_LENGTH)), 0);
    memory.writeU32(at, memory.readU32(at) | mm.HDR_DONE);
    notify(emu, timers, device.listener, mm.MM_MOM_DONE, handle, header);
  });

  withOutput('midiOutPrepareHeader', 3, () => {
    const at = emu.readArg(1) + mm.HDR_FLAGS;
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    memory.writeU32(at, memory.readU32(at) & ~mm.HDR_DONE | mm.HDR_PREPARED);
  });
  withOutput('midiOutUnprepareHeader', 3, () => {
    const at = emu.readArg(1) + mm.HDR_FLAGS;
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    if (memory.readU32(at) & mm.MHDR_INQUEUE) return mm.MIDIERR_STILLPLAYING;
    memory.writeU32(at, memory.readU32(at) & ~mm.HDR_PREPARED);
  });
  withOutput('midiOutGetID', 2, () => {
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    memory.writeU32(emu.readArg(1), 0);
  });

  winmm.register('midiOutGetVolume', 2, () => {
    if (!isDevice(emu.readArg(0)) && !output()) return mm.MMSYSERR_INVALHANDLE;
    if (!emu.readArg(1)) return mm.MMSYSERR_INVALPARAM;
    memory.writeU32(emu.readArg(1), volume);
    return mm.MMSYSERR_NOERROR;
  });
  winmm.register('midiOutSetVolume', 2, () => {
    if (!isDevice(emu.readArg(0)) && !output()) return mm.MMSYSERR_INVALHANDLE;
    volume = emu.readArg(1);
    for (const [, device] of emu.handles.findByType<MidiOut>('midiout')) device.setVolume(volume);
    return mm.MMSYSERR_NOERROR;
  });
  // Instruments are always there
  withOutput('midiOutCachePatches', 4, () => mm.MMSYSERR_NOTSUPPORTED);
  withOutput('midiOutCacheDrumPatches', 4, () => mm.MMSYSERR_NOTSUPPORTED);
  winmm.register('midiOutMessage', 4, () => mm.MMSYSERR_NOTSUPPORTED);
}
