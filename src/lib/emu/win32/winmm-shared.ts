import type { Emulator, Win32Dll } from '../emulator';
import type { MmTimers } from './mm-timer';
import * as mm from './winmm-constants';

const ERROR_TEXTS: Record<number, string> = {
  [mm.MMSYSERR_NOERROR]: 'The specified command was carried out.',
  1: 'Undefined external error.',
  [mm.MMSYSERR_BADDEVICEID]: 'A device ID has been used that is out of range for your system.',
  3: 'The driver was not enabled.',
  4: 'The specified device is already in use. Wait until it is free, and then try again.',
  [mm.MMSYSERR_INVALHANDLE]: 'The specified device handle is invalid.',
  6: 'There is no driver installed on your system.',
  7: 'There is not enough memory available for this task. Quit one or more applications to increase available memory, and then try again.',
  [mm.MMSYSERR_NOTSUPPORTED]: 'This function is not supported. Use the Capabilities function to determine which functions and messages the driver supports.',
  9: 'An error number was specified that is not defined in the system.',
  [mm.MMSYSERR_INVALFLAG]: 'An invalid flag was passed to a system function.',
  [mm.MMSYSERR_INVALPARAM]: 'An invalid parameter was passed to a system function.',
  [mm.WAVERR_BADFORMAT]: 'The specified format is not supported or cannot be translated. Use the Capabilities function to determine the supported formats.',
  [mm.WAVERR_STILLPLAYING]: 'Cannot perform this operation while media data is still playing. Reset the device, or wait until the data is finished playing.',
  [mm.WAVERR_UNPREPARED]: 'The wave header was not prepared. Use the Prepare function to prepare the header, and then try again.',
  [mm.MIDIERR_UNPREPARED]: 'The MIDI header was not prepared. Use the Prepare function to prepare the header, and then try again.',
  [mm.MIDIERR_STILLPLAYING]: 'Cannot perform this operation while media data is still playing. Reset the device, or wait until the data is finished playing.',
};
const MMSYSERR_BADERRNUM = 9;

/** Whom a device tells about its progress */
export interface Listener { callback: number; instance: number; flags: number }

export function notify(emu: Emulator, timers: MmTimers, { callback, instance, flags }: Listener, message: number, handle: number, header: number): void {
  if (!callback) return;
  switch (flags & mm.CALLBACK_TYPEMASK) {
    case mm.CALLBACK_WINDOW: emu.postMessage(callback, message, handle, header); break;
    case mm.CALLBACK_THREAD: {
      const thread = emu.threads.find(one => one.id === callback);
      if (thread) emu.postMessage(0, message, handle, header, thread);
      break;
    }
    case mm.CALLBACK_FUNCTION: timers.call(callback, [handle, message, instance, header, 0]); break;
    case mm.CALLBACK_EVENT: emu._signalEvent?.(callback); break;
  }
}

/** Register a function for ANSI and for wide strings; `write` puts at most `room` characters, with the zero */
export function registerText(emu: Emulator, dll: Win32Dll, name: string, args: number, handler: (write: (at: number, text: string, room: number) => void, wide: boolean) => number): void {
  const { memory } = emu;
  dll.register(`${name}A`, args, () => handler((at, text, room) => memory.writeCString(at, text.slice(0, room - 1)), false));
  dll.register(`${name}W`, args, () => handler((at, text, room) => memory.writeUTF16String(at, text.slice(0, room - 1)), true));
}

export function registerErrorText(emu: Emulator, dll: Win32Dll, name: string): void {
  registerText(emu, dll, name, 3, write => { // (error, text, characters)
    const text = ERROR_TEXTS[emu.readArg(0)], at = emu.readArg(1), room = emu.readArg(2);
    if (text === undefined) return MMSYSERR_BADERRNUM;
    if (!at) return mm.MMSYSERR_INVALPARAM;
    if (room) write(at, text, room);
    return mm.MMSYSERR_NOERROR;
  });
}

/** The start that the structures with the abilities of a device share; returns where the rest begins */
export function writeCaps(emu: Emulator, at: number, product: string, write: (at: number, text: string, room: number) => void, wide: boolean): number {
  const { memory } = emu, MANUFACTURER_MICROSOFT = 1, VERSION = 0x0500, OFFSET_NAME = 8, nameBytes = mm.MAXPNAMELEN * (wide ? 2 : 1);
  memory.writeU16(at, MANUFACTURER_MICROSOFT);
  memory.writeU16(at + 2, 1);
  memory.writeU32(at + 4, VERSION);
  for (let i = 0; i < nameBytes; i++) memory.writeU8(at + OFFSET_NAME + i, 0);
  write(at + OFFSET_NAME, product, mm.MAXPNAMELEN);
  return at + OFFSET_NAME + nameBytes;
}

export interface SampleFormat { tag: number; channels: number; rate: number; bits: number; frameBytes: number }

const OFFSET_SUBFORMAT = 24, MIN_RATE = 3000, MAX_RATE = 384000, MAX_CHANNELS = 8;

/** A WAVEFORMATEX that can be played; null for others */
export function readFormat(emu: Emulator, at: number): SampleFormat | null {
  const { memory } = emu;
  let tag = memory.readU16(at);
  const channels = memory.readU16(at + 2), rate = memory.readU32(at + 4), bits = memory.readU16(at + 14);
  if (tag === mm.WAVE_FORMAT_EXTENSIBLE) tag = memory.readU16(at + OFFSET_SUBFORMAT);
  const known = tag === mm.WAVE_FORMAT_PCM ? [8, 16, 24, 32].includes(bits) : tag === mm.WAVE_FORMAT_IEEE_FLOAT && bits === 32;
  if (!known || !channels || channels > MAX_CHANNELS || rate < MIN_RATE || rate > MAX_RATE) return null;
  return { tag, channels, rate, bits, frameBytes: channels * bits / 8 };
}

/** Sound of a program as numbers between -1 and 1, for each channel */
export function decodeSamples(bytes: Uint8Array, { tag, channels, bits, frameBytes }: SampleFormat): Float32Array<ArrayBuffer>[] {
  const frames = Math.floor(bytes.length / frameBytes), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const read = tag === mm.WAVE_FORMAT_IEEE_FLOAT ? (at: number) => view.getFloat32(at, true)
    : bits === 8 ? (at: number) => (view.getUint8(at) - 0x80) / 0x80
    : bits === 16 ? (at: number) => view.getInt16(at, true) / 0x8000
    : bits === 24 ? (at: number) => (view.getUint16(at, true) | view.getInt8(at + 2) << 16) / 0x800000
    : (at: number) => view.getInt32(at, true) / 0x80000000;
  return Array.from({ length: channels }, (_, channel) => {
    const samples = new Float32Array(frames);
    for (let i = 0, at = channel * bits / 8; i < frames; i++, at += frameBytes) samples[i] = read(at);
    return samples;
  });
}

/** Writes an MMTIME in the unit that the program asks for, if there is such a position, otherwise in the first */
export function writePosition(emu: Emulator, at: number, positions: [unit: number, value: number][]): void {
  const wanted = emu.memory.readU32(at), [unit, value] = positions.find(([one]) => one === wanted) ?? positions[0];
  emu.memory.writeU32(at, unit);
  emu.memory.writeU32(at + 4, Math.max(0, Math.floor(value)) >>> 0);
}

/** Left volume in the low word, right volume in the high word */
export const volumePair = (value: number): [number, number] => [(value & 0xFFFF) / 0xFFFF, (value >>> 16) / 0xFFFF];
