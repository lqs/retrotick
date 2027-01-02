import { MmTimers } from './mm-timer';
import { registerMixer } from './winmm-mixer';
import { registerMmio } from './winmm-mmio';
import { MMSYSERR_BADDEVICEID, MMSYSERR_INVALHANDLE, MMSYSERR_INVALPARAM } from './winmm-constants';
import { registerMidiOut } from './winmm-midi-out';
import { registerMidiStream } from './winmm-midi-stream';
import { registerErrorText } from './winmm-shared';
import { registerWaveIn } from './winmm-wave-in';
import { registerWaveOut } from './winmm-wave-out';
import type { Emulator } from '../emulator';
import { registerMci } from './mci';
import { rvaToFileOffset } from '../../pe/read';

// PlaySound flags
const SND_NODEFAULT   = 0x0002;
const SND_MEMORY      = 0x0004;
const SND_LOOP        = 0x0008;
const SND_PURGE       = 0x0040;
const SND_RESOURCE_ID = 0x00040000;

const RT_RCDATA = 10;

/**
 * Parse a RIFF WAV from a Uint8Array and return an AudioBuffer.
 * Returns null if the data is not valid WAV.
 */
function parseWav(data: Uint8Array, audioCtx: AudioContext): AudioBuffer | null {
  if (data.length < 44) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  // RIFF header
  const riff = view.getUint32(0, false); // 'RIFF' big-endian
  if (riff !== 0x52494646) return null;
  const wave = view.getUint32(8, false); // 'WAVE'
  if (wave !== 0x57415645) return null;

  // Find 'fmt ' and 'data' chunks
  let fmtOffset = -1, dataOffset = -1, dataSize = 0;
  let pos = 12;
  while (pos + 8 <= data.length) {
    const chunkId = view.getUint32(pos, false);
    const chunkSize = view.getUint32(pos + 4, true);
    if (chunkId === 0x666D7420) { // 'fmt '
      fmtOffset = pos + 8;
    } else if (chunkId === 0x64617461) { // 'data'
      dataOffset = pos + 8;
      dataSize = Math.min(chunkSize, data.length - dataOffset); // some files claim more than they hold
    }
    pos += 8 + ((chunkSize + 1) & ~1); // pad to word boundary
  }

  if (fmtOffset < 0 || dataOffset < 0) return null;

  const formatTag = view.getUint16(fmtOffset, true);
  if (formatTag !== WAVE_FORMAT_PCM) return null;

  const channels = view.getUint16(fmtOffset + 2, true);
  const sampleRate = view.getUint32(fmtOffset + 4, true);
  const bitsPerSample = view.getUint16(fmtOffset + 14, true);
  const bytesPerSample = bitsPerSample >> 3;
  const numSamples = Math.floor(dataSize / (bytesPerSample * channels));
  if (numSamples === 0) return null;

  const audioBuffer = audioCtx.createBuffer(channels, numSamples, sampleRate);
  const pcm = new DataView(data.buffer, data.byteOffset + dataOffset, dataSize);

  for (let ch = 0; ch < channels; ch++) {
    const channelData = audioBuffer.getChannelData(ch);
    for (let i = 0; i < numSamples; i++) {
      const byteOff = (i * channels + ch) * bytesPerSample;
      if (byteOff + bytesPerSample > dataSize) break;
      if (bitsPerSample === 8) {
        channelData[i] = (pcm.getUint8(byteOff) - 128) / 128;
      } else {
        channelData[i] = pcm.getInt16(byteOff, true) / 32768;
      }
    }
  }

  return audioBuffer;
}

/**
 * Search resource directory for entries matching a string type name (e.g. "WAVE").
 * The standard findResourceEntry only handles numeric type IDs.
 */
function findResourceByTypeName(emu: Emulator, typeName: string, nameId: number | string): { dataRva: number; dataSize: number } | null {
  const resRva = emu.pe.resourceRva;
  if (!resRva) return null;
  const base = emu.pe.imageBase + resRva;
  const typeUpper = typeName.toUpperCase();

  const numNamed1 = emu.memory.readU16(base + 12);
  const numId1 = emu.memory.readU16(base + 14);
  let offset1 = base + 16;

  for (let i = 0; i < numNamed1 + numId1; i++) {
    const id = emu.memory.readU32(offset1);
    const off = emu.memory.readU32(offset1 + 4);
    offset1 += 8;

    // Check if this type entry is a named type matching our string
    if (!(id & 0x80000000)) continue; // skip numeric types
    const strAddr = base + (id & 0x7FFFFFFF);
    const strLen = emu.memory.readU16(strAddr);
    let s = '';
    for (let k = 0; k < strLen; k++) {
      s += String.fromCharCode(emu.memory.readU16(strAddr + 2 + k * 2));
    }
    if (s.toUpperCase() !== typeUpper) continue;
    if (!(off & 0x80000000)) continue;

    // Level 2: find the name/id
    const dir2 = base + (off & 0x7FFFFFFF);
    const numNamed2 = emu.memory.readU16(dir2 + 12);
    const numId2 = emu.memory.readU16(dir2 + 14);
    let offset2 = dir2 + 16;
    const nameIsString = typeof nameId === 'string';
    const nameUpper = nameIsString ? (nameId as string).toUpperCase() : '';

    for (let j = 0; j < numNamed2 + numId2; j++) {
      const id2 = emu.memory.readU32(offset2);
      const off2 = emu.memory.readU32(offset2 + 4);
      offset2 += 8;

      let match = false;
      if (nameIsString) {
        if (id2 & 0x80000000) {
          const addr = base + (id2 & 0x7FFFFFFF);
          const len = emu.memory.readU16(addr);
          let ns = '';
          for (let k = 0; k < len; k++) ns += String.fromCharCode(emu.memory.readU16(addr + 2 + k * 2));
          match = ns.toUpperCase() === nameUpper;
        }
      } else {
        if (!(id2 & 0x80000000) && id2 === nameId) match = true;
      }
      if (!match) continue;

      // Level 3: language — take first
      if (!(off2 & 0x80000000)) {
        const dataEntry = base + off2;
        return { dataRva: emu.memory.readU32(dataEntry), dataSize: emu.memory.readU32(dataEntry + 4) };
      }
      const dir3 = base + (off2 & 0x7FFFFFFF);
      const n3 = emu.memory.readU16(dir3 + 12) + emu.memory.readU16(dir3 + 14);
      if (n3 > 0) {
        const off3 = emu.memory.readU32(dir3 + 16 + 4);
        if (!(off3 & 0x80000000)) {
          const dataEntry = base + off3;
          return { dataRva: emu.memory.readU32(dataEntry), dataSize: emu.memory.readU32(dataEntry + 4) };
        }
      }
    }
  }
  return null;
}

function entryToUint8Array(emu: Emulator, entry: { dataRva: number; dataSize: number }): Uint8Array | null {
  try {
    let fileOffset: number;
    try {
      fileOffset = rvaToFileOffset(entry.dataRva, emu.peInfo.sections);
    } catch {
      fileOffset = entry.dataRva;
    }
    return new Uint8Array(emu.arrayBuffer, fileOffset, entry.dataSize);
  } catch {
    return null;
  }
}

/**
 * Try to find WAV resource data by name/id.
 * PlaySound with SND_RESOURCE looks up resource type "WAVE" first, then RT_RCDATA.
 */
function findWavResource(emu: Emulator, nameId: number | string): Uint8Array | null {
  // Try string type "WAVE" (most common for WAV resources)
  const entry = findResourceByTypeName(emu, 'WAVE', nameId);
  if (entry) {
    const data = entryToUint8Array(emu, entry);
    if (data) return data;
  }

  // Fall back to RT_RCDATA
  const rcEntry = emu.findResourceEntry(RT_RCDATA, nameId);
  if (rcEntry) {
    const data = entryToUint8Array(emu, rcEntry);
    if (data) return data;
  }

  return null;
}

const WAVE_FORMAT_PCM = 1;

export function registerWinmm(emu: Emulator): void {
  const winmm = emu.registerDll('WINMM.DLL');

  // Currently playing looping sound source — stop when a new sound plays
  let loopingSource: AudioBufferSourceNode | null = null;

  function stopLooping() {
    if (loopingSource) {
      try { loopingSource.stop(); } catch { /* already stopped */ }
      loopingSource = null;
    }
  }

  function ensureAudioContext(): AudioContext | null {
    if (typeof AudioContext === 'undefined') return null;
    if (!emu.audioContext) return null;
    if (emu.audioContext.state === 'suspended') {
      emu.audioContext.resume();
    }
    return emu.audioContext;
  }

  /**
   * Resolve WAV data from the arguments and flags.
   * Returns a Uint8Array of the WAV file, or null.
   */
  function resolveWavData(pszSound: number, fdwSound: number, isWide: boolean): Uint8Array | null {
    if (!pszSound) return null;

    if (fdwSound & SND_MEMORY) {
      // pszSound points to in-memory WAV data
      // We need to parse the RIFF header to determine size
      if (pszSound === 0) return null;
      const riffSig = emu.memory.readU32(pszSound);
      if (riffSig !== 0x46464952) return null; // 'RIFF' little-endian
      const fileSize = emu.memory.readU32(pszSound + 4) + 8;
      const wavData = new Uint8Array(fileSize);
      for (let i = 0; i < fileSize; i++) {
        wavData[i] = emu.memory.readU8(pszSound + i);
      }
      return wavData;
    }

    if (fdwSound & SND_RESOURCE_ID) {
      // pszSound is a resource name/id
      // If SND_RESOURCE_ID is set without SND_MEMORY, pszSound is a resource identifier
      const nameId = pszSound; // numeric resource ID
      return findWavResource(emu, nameId);
    }

    // Otherwise pszSound is a filename string — we can try to find it as a resource by name
    const name = isWide ? emu.memory.readUTF16String(pszSound) : emu.memory.readCString(pszSound);
    if (!name) return null;

    // Try as numeric resource ID (if the string is a number)
    const numId = parseInt(name, 10);
    if (!isNaN(numId)) {
      const data = findWavResource(emu, numId);
      if (data) return data;
    }

    // Try as string resource name
    const data = findWavResource(emu, name);
    if (data) return data;

    // Try as a filename — resolve path and look up in filesystem/additionalFiles
    const resolved = emu.resolvePath(name);
    const fileInfo = emu.fs.findFile(resolved, emu.additionalFiles);
    if (fileInfo) {
      if (fileInfo.source === 'additional') {
        const ab = emu.additionalFiles.get(fileInfo.name);
        if (ab) return new Uint8Array(ab);
      } else if (fileInfo.source === 'external') {
        const ext = emu.fs.externalFiles.get(resolved.toUpperCase());
        if (ext) return ext.data;
      }
    }

    console.log(`[WINMM] PlaySound: cannot find sound "${name}"`);
    return null;
  }

  function playSoundImpl(pszSound: number, fdwSound: number, isWide: boolean): number {
    // SND_PURGE: stop currently playing sound
    if (fdwSound & SND_PURGE || pszSound === 0) {
      stopLooping();
      return 1;
    }

    const wavData = resolveWavData(pszSound, fdwSound, isWide);
    if (!wavData) {
      return (fdwSound & SND_NODEFAULT) ? 0 : 1;
    }

    const ctx = ensureAudioContext();
    if (!ctx) return (fdwSound & SND_NODEFAULT) ? 0 : 1;
    const audioBuffer = parseWav(wavData, ctx);
    if (!audioBuffer) {
      console.warn('[WINMM] PlaySound: failed to parse WAV data');
      return 0;
    }

    // Stop any currently looping sound
    stopLooping();

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    if (fdwSound & SND_LOOP) {
      source.loop = true;
      loopingSource = source;
    }

    source.start(0);
    return 1;
  }

  winmm.register('PlaySoundA', 3, () => {
    const pszSound = emu.readArg(0);
    const _hmod = emu.readArg(1);
    const fdwSound = emu.readArg(2);
    return playSoundImpl(pszSound, fdwSound, false);
  });

  winmm.register('PlaySoundW', 3, () => {
    const pszSound = emu.readArg(0);
    const _hmod = emu.readArg(1);
    const fdwSound = emu.readArg(2);
    return playSoundImpl(pszSound, fdwSound, true);
  });

  // sndPlaySoundA(pszSound, fuSound) — simplified version, 2 args
  winmm.register('sndPlaySoundA', 2, () => {
    const pszSound = emu.readArg(0);
    const fuSound = emu.readArg(1);
    return playSoundImpl(pszSound, fuSound, false);
  });
  winmm.register('sndPlaySoundW', 2, () => playSoundImpl(emu.readArg(0), emu.readArg(1), true));
  winmm.register('timeGetTime', 0, () => (Date.now() & 0xFFFFFFFF) >>> 0);

  // timeGetDevCaps(lpTimeCaps, uSize) → MMRESULT
  // TIMECAPS: wPeriodMin(4), wPeriodMax(4) = 8 bytes
  winmm.register('timeGetDevCaps', 2, () => {
    const lpTimeCaps = emu.readArg(0);
    const uSize = emu.readArg(1);
    if (lpTimeCaps && uSize >= 8) {
      emu.memory.writeU32(lpTimeCaps, 1);      // wPeriodMin = 1ms
      emu.memory.writeU32(lpTimeCaps + 4, 1000000); // wPeriodMax
    }
    return 0; // TIMERR_NOERROR
  });

  // timeBeginPeriod(uPeriod) → MMRESULT
  winmm.register('timeBeginPeriod', 1, () => 0);

  // timeEndPeriod(uPeriod) → MMRESULT
  winmm.register('timeEndPeriod', 1, () => 0);

  const TIMERR_NOERROR = 0;
  const timers = new MmTimers(emu);

  // timeSetEvent(uDelay, uResolution, lpTimeProc, dwUser, fuEvent) → timerID
  winmm.register('timeSetEvent', 5, () => timers.set(emu.readArg(0), emu.readArg(2), emu.readArg(3), emu.readArg(4)));

  // timeKillEvent(uTimerID) → MMRESULT
  winmm.register('timeKillEvent', 1, () => timers.kill(emu.readArg(0)) ? TIMERR_NOERROR : MMSYSERR_INVALPARAM);

  registerMci(emu);

  registerWaveOut(emu, winmm, timers);
  registerWaveIn(emu, winmm, timers);
  registerMidiOut(emu, winmm, timers);
  registerMidiStream(emu, winmm, timers);

  // Line-in, CD audio and other auxiliary devices, and MIDI keyboards — none
  winmm.register('auxGetNumDevs', 0, () => 0);
  winmm.register('midiInGetNumDevs', 0, () => 0);
  for (const [name, args] of [['auxGetDevCapsA', 3], ['auxGetDevCapsW', 3], ['auxGetVolume', 2], ['auxSetVolume', 2], ['auxOutMessage', 4],
    ['midiInGetDevCapsA', 3], ['midiInGetDevCapsW', 3], ['midiInOpen', 5]] as const) winmm.register(name, args, () => MMSYSERR_BADDEVICEID);
  for (const [name, args] of [['midiInClose', 1], ['midiInStart', 1], ['midiInStop', 1], ['midiInReset', 1], ['midiInGetID', 2], ['midiInMessage', 4],
    ['midiInPrepareHeader', 3], ['midiInUnprepareHeader', 3], ['midiInAddBuffer', 3], ['midiConnect', 3], ['midiDisconnect', 3]] as const) {
    winmm.register(name, args, () => MMSYSERR_INVALHANDLE);
  }
  registerErrorText(emu, winmm, 'midiInGetErrorText');

  registerMmio(emu, winmm);
  registerMixer(winmm);

  // Joystick APIs
  const JOYERR_UNPLUGGED = 167;
  winmm.register('joyGetNumDevs', 0, () => 0); // no joysticks
  winmm.register('joyGetDevCapsA', 3, () => JOYERR_UNPLUGGED);
  winmm.register('joyGetDevCapsW', 3, () => JOYERR_UNPLUGGED);
  winmm.register('joyGetPos', 2, () => JOYERR_UNPLUGGED);
  winmm.register('joyGetPosEx', 2, () => JOYERR_UNPLUGGED);
}
