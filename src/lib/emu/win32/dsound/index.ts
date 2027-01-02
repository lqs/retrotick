import type { Emulator } from '../../emulator';
import { ComClass } from '../com-class';
import type { ComMethods } from '../com-object';
import { Mixer, frameCount, type SampleFormat, type Voice } from './mixer';

const DS_OK = 0;
const DSERR_INVALIDPARAM = 0x80070057;
const E_NOINTERFACE = 0x80004002;

const IID_IUNKNOWN = 0;
const IID_IDIRECTSOUND = 0x279AFA83, IID_IDIRECTSOUND8 = 0xC50A7E93;
const IID_IDIRECTSOUNDBUFFER = 0x279AFA85, IID_IDIRECTSOUNDBUFFER8 = 0x6825A449;

const DSBCAPS_PRIMARYBUFFER = 0x1;
const DSBPLAY_LOOPING = 0x1;
const DSBSTATUS_PLAYING = 0x1, DSBSTATUS_LOOPING = 0x4;
const DSBLOCK_FROMWRITECURSOR = 0x1, DSBLOCK_ENTIREBUFFER = 0x2;
const DSBFREQUENCY_ORIGINAL = 0;
const DSSPEAKER_STEREO = 0x4;
const WAVE_FORMAT_PCM = 1, SIZEOF_WAVEFORMATEX = 18;
const PRIMARY_BUFFER_SIZE = 4096;
const DEFAULT_FORMAT: SampleFormat = { channels: 2, sampleRate: 22050, bits: 8 };

const SIZEOF_DSCAPS = 96, SIZEOF_DSBCAPS = 20;
const DSCAPS_SUPPORTED = 0x1F | 0xF00; // mono and stereo, 8 and 16 bits, any rate, for all buffers
const MIN_RATE = 100, MAX_RATE = 100000;

// Stack arguments of the IDirectSound8 and IDirectSoundBuffer methods
const DS_ARGS = [3, 1, 1, 4, 2, 3, 3, 1, 2, 2, 2, 2];
const BUFFER_ARGS = [3, 1, 1, 2, 3, 4, 2, 2, 2, 2, 3, 8, 4, 2, 2, 2, 2, 2, 1, 5, 1];

interface SoundBuffer extends Voice { flags: number; references: number }
interface Device { references: number }

function readFormat(emu: Emulator, address: number): SampleFormat {
  return { channels: emu.memory.readU16(address + 2) || 1, sampleRate: emu.memory.readU32(address + 4) || DEFAULT_FORMAT.sampleRate, bits: emu.memory.readU16(address + 14) || 8 };
}

function bufferMethods(emu: Emulator, mixer: Mixer) {
  return (get: () => SoundBuffer): ComMethods => {
    const { memory } = emu;
    const out = (value: number): number => { memory.writeU32(emu.readArg(1), value); return DS_OK; };
    const blockAlign = (): number => (get().format.channels * get().format.bits) >> 3;
    return {
      0: () => { // QueryInterface(this, iid, out)
        const iid = memory.readU32(emu.readArg(1));
        const known = [IID_IUNKNOWN, IID_IDIRECTSOUNDBUFFER, IID_IDIRECTSOUNDBUFFER8].includes(iid);
        if (known) get().references++;
        memory.writeU32(emu.readArg(2), known ? emu.readArg(0) : 0);
        return known ? DS_OK : E_NOINTERFACE;
      },
      1: () => ++get().references,
      2: () => {
        const buffer = get();
        buffer.references = Math.max(0, buffer.references - 1);
        if (!buffer.references) mixer.stop(buffer);
        return buffer.references;
      },
      3: () => { // GetCaps(this, caps)
        [SIZEOF_DSBCAPS, get().flags, get().size, 0, 0].forEach((value, i) => memory.writeU32(emu.readArg(1) + i * 4, value));
        return DS_OK;
      },
      4: () => { // GetCurrentPosition(this, play, write)
        const { play, write } = mixer.cursors(get());
        if (emu.readArg(1)) memory.writeU32(emu.readArg(1), Math.floor(play) * blockAlign());
        if (emu.readArg(2)) memory.writeU32(emu.readArg(2), Math.floor(write) * blockAlign());
        return DS_OK;
      },
      5: () => { // GetFormat(this, format, size, written)
        const address = emu.readArg(1), written = emu.readArg(3);
        const { channels, sampleRate, bits } = get().format;
        if (address && emu.readArg(2) >= SIZEOF_WAVEFORMATEX - 2) {
          memory.writeU16(address, WAVE_FORMAT_PCM);
          memory.writeU16(address + 2, channels);
          memory.writeU32(address + 4, sampleRate);
          memory.writeU32(address + 8, sampleRate * blockAlign());
          memory.writeU16(address + 12, blockAlign());
          memory.writeU16(address + 14, bits);
          if (emu.readArg(2) >= SIZEOF_WAVEFORMATEX) memory.writeU16(address + 16, 0);
        }
        if (written) memory.writeU32(written, SIZEOF_WAVEFORMATEX);
        return DS_OK;
      },
      6: () => out(get().volume),
      7: () => out(get().pan),
      8: () => out(get().frequency),
      9: () => out(mixer.isPlaying(get()) ? DSBSTATUS_PLAYING | (get().looping ? DSBSTATUS_LOOPING : 0) : 0),
      10: () => DS_OK, // Initialize
      11: () => { // Lock(this, offset, bytes, pointer1, size1, pointer2, size2, flags)
        const buffer = get(), flags = emu.readArg(7);
        const offset = flags & DSBLOCK_FROMWRITECURSOR ? mixer.cursors(buffer).write * blockAlign() : emu.readArg(1);
        const bytes = flags & DSBLOCK_ENTIREBUFFER ? buffer.size : emu.readArg(2);
        if (offset >= buffer.size || bytes > buffer.size) return DSERR_INVALIDPARAM;
        const size1 = Math.min(bytes, buffer.size - offset), size2 = bytes - size1;
        const store = (index: number, value: number): void => { if (emu.readArg(index)) memory.writeU32(emu.readArg(index), value); };
        store(3, buffer.address + offset);
        store(4, size1);
        store(5, size2 ? buffer.address : 0);
        store(6, size2);
        return DS_OK;
      },
      12: () => { // Play(this, reserved, priority, flags)
        // The primary buffer is where the others are mixed; it has no sound of its own
        if (!(get().flags & DSBCAPS_PRIMARYBUFFER)) mixer.play(get(), (emu.readArg(3) & DSBPLAY_LOOPING) !== 0);
        return DS_OK;
      },
      13: () => { mixer.seek(get(), Math.floor(emu.readArg(1) / blockAlign()) % Math.max(1, frameCount(get()))); return DS_OK; },
      14: () => { // SetFormat(this, format)
        get().format = readFormat(emu, emu.readArg(1));
        get().frequency = get().format.sampleRate;
        return DS_OK;
      },
      15: () => { get().volume = emu.readArg(1) | 0; return DS_OK; },
      16: () => { get().pan = emu.readArg(1) | 0; return DS_OK; },
      17: () => {
        const frequency = emu.readArg(1);
        mixer.tune(get(), frequency === DSBFREQUENCY_ORIGINAL ? get().format.sampleRate : frequency);
        return DS_OK;
      },
      18: () => { mixer.stop(get()); return DS_OK; },
      19: () => { mixer.written(get()); return DS_OK; }, // Unlock
      20: () => DS_OK, // Restore
    };
  };
}

function deviceMethods(emu: Emulator, buffers: ComClass<SoundBuffer>) {
  return (get: () => Device): ComMethods => {
    const { memory } = emu;
    return {
      0: () => { // QueryInterface(this, iid, out)
        const known = [IID_IUNKNOWN, IID_IDIRECTSOUND, IID_IDIRECTSOUND8].includes(memory.readU32(emu.readArg(1)));
        if (known) get().references++;
        memory.writeU32(emu.readArg(2), known ? emu.readArg(0) : 0);
        return known ? DS_OK : E_NOINTERFACE;
      },
      1: () => ++get().references,
      2: () => (get().references = Math.max(0, get().references - 1)),
      3: () => { // CreateSoundBuffer(this, desc, out, outer)
        const desc = emu.readArg(1), result = emu.readArg(2);
        if (!desc || !result) return DSERR_INVALIDPARAM;
        const flags = memory.readU32(desc + 4), formatAddress = memory.readU32(desc + 16);
        const primary = (flags & DSBCAPS_PRIMARYBUFFER) !== 0;
        const size = primary ? PRIMARY_BUFFER_SIZE : memory.readU32(desc + 8);
        if (!size || (!primary && !formatAddress)) return DSERR_INVALIDPARAM;
        const format = formatAddress ? readFormat(emu, formatAddress) : DEFAULT_FORMAT;
        memory.writeU32(result, buffers.create({
          address: emu.allocHeap(size), size, format, frequency: format.sampleRate, flags, references: 1,
          volume: 0, pan: 0, looping: false, position: 0, since: 0,
        }));
        return DS_OK;
      },
      4: () => { // GetCaps(this, caps)
        const address = emu.readArg(1);
        memory.fill(address, SIZEOF_DSCAPS, 0);
        [SIZEOF_DSCAPS, DSCAPS_SUPPORTED, MIN_RATE, MAX_RATE, 1].forEach((value, i) => memory.writeU32(address + i * 4, value));
        return DS_OK;
      },
      5: () => { // DuplicateSoundBuffer(this, source, out)
        const source = buffers.get(emu.readArg(1));
        if (!source) return DSERR_INVALIDPARAM;
        memory.writeU32(emu.readArg(2), buffers.create({ ...source, references: 1, looping: false, position: 0, since: 0 }));
        return DS_OK;
      },
      6: () => DS_OK, // SetCooperativeLevel
      7: () => DS_OK, // Compact
      8: () => { memory.writeU32(emu.readArg(1), DSSPEAKER_STEREO); return DS_OK; },
      9: () => DS_OK, // SetSpeakerConfig
      10: () => DS_OK, // Initialize
      11: () => { memory.writeU32(emu.readArg(1), 0); return DS_OK; }, // VerifyCertification
    };
  };
}

export function registerDsound(emu: Emulator): void {
  const dsound = emu.registerDll('DSOUND.DLL');
  const mixer = new Mixer(emu);
  const buffers = new ComClass<SoundBuffer>(emu, 'IDirectSoundBuffer', BUFFER_ARGS, bufferMethods(emu, mixer));
  const devices = new ComClass<Device>(emu, 'IDirectSound', DS_ARGS, deviceMethods(emu, buffers));

  // DirectSoundCreate(guid, out, outer)
  const create = (): number => {
    if (!emu.readArg(1)) return DSERR_INVALIDPARAM;
    emu.memory.writeU32(emu.readArg(1), devices.create({ references: 1 }));
    return DS_OK;
  };
  dsound.register('DirectSoundCreate', 3, create);
  dsound.register('DirectSoundCreate8', 3, create);

  // DirectSoundEnumerate(callback, context): the default device without a GUID, then each device
  const enumerate = (wide: boolean) => (): number => {
    const callback = emu.readArg(0), context = emu.readArg(1);
    if (!callback) return DSERR_INVALIDPARAM;
    const store = (text: string): number => {
      const address = emu.allocHeap((text.length + 1) * 2);
      if (wide) emu.memory.writeUTF16String(address, text); else emu.memory.writeCString(address, text);
      return address;
    };
    const guid = emu.allocHeap(16);
    emu.memory.writeU32(guid, 1);
    const module = store('');
    for (const [id, name] of [[0, 'Primary Sound Driver'], [guid, 'Default Audio Device']] as const) {
      if (emu.callCallback(callback, [id, store(name), module, context]) === 0) break;
    }
    return DS_OK;
  };
  dsound.register('DirectSoundEnumerateA', 2, enumerate(false));
  dsound.register('DirectSoundEnumerateW', 2, enumerate(true));
}
