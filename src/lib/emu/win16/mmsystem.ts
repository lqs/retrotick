import type { Emulator } from '../emulator';

// Win16 MMSYSTEM module — no audio, MIDI, joystick or MCI devices are present.
// Device counts are zero and opening a device fails, so programs run silently.

const MMSYSERR_BADDEVICEID = 2;
const MMSYSERR_INVALHANDLE = 5;
const MMSYSERR_NOTSUPPORTED = 8;
const TIMERR_NOERROR = 0;
const TIMERR_NOCANDO = 97;
const JOYERR_UNPLUGGED = 167;
const MCIERR_INVALID_DEVICE_ID = 257;
const MCIERR_DEVICE_NOT_INSTALLED = 306;
const TIME_MS = 1;

export function registerWin16Mmsystem(emu: Emulator): void {
  const mm = emu.registerModule16('MMSYSTEM');
  /** Register an export that always returns the same value */
  const fixed = (ordinal: number, name: string, stackBytes: number, value: number): void =>
    mm.register(name, stackBytes, () => value, ordinal);
  const clearText = (byteOffset: number): void => {
    const addr = emu.readArg16FarPtr(byteOffset);
    if (addr) emu.memory.writeU8(addr, 0);
  };
  const now = (): number => Math.floor(performance.now()) >>> 0;

  fixed(2, 'sndPlaySound', 6, 1);
  fixed(5, 'mmsystemGetVersion', 0, 0x030A);
  fixed(30, 'OutputDebugStr', 4, 0);

  // Joystick
  fixed(101, 'joyGetNumDevs', 0, 0);
  fixed(102, 'joyGetDevCaps', 8, MMSYSERR_BADDEVICEID);
  fixed(103, 'joyGetPos', 6, JOYERR_UNPLUGGED);
  fixed(104, 'joyGetThreshold', 6, JOYERR_UNPLUGGED);
  fixed(105, 'joyReleaseCapture', 2, JOYERR_UNPLUGGED);
  fixed(106, 'joySetCapture', 8, JOYERR_UNPLUGGED);
  fixed(107, 'joySetThreshold', 4, JOYERR_UNPLUGGED);
  fixed(109, 'joySetCalibration', 26, JOYERR_UNPLUGGED);

  // MIDI output
  fixed(201, 'midiOutGetNumDevs', 0, 0);
  fixed(202, 'midiOutGetDevCaps', 8, MMSYSERR_BADDEVICEID);
  mm.register('midiOutGetErrorText', 8, () => { clearText(2); return 0; }, 203);
  fixed(204, 'midiOutOpen', 18, MMSYSERR_BADDEVICEID);
  fixed(205, 'midiOutClose', 2, MMSYSERR_INVALHANDLE);
  fixed(206, 'midiOutPrepareHeader', 8, MMSYSERR_INVALHANDLE);
  fixed(207, 'midiOutUnprepareHeader', 8, MMSYSERR_INVALHANDLE);
  fixed(208, 'midiOutShortMsg', 6, MMSYSERR_INVALHANDLE);
  fixed(209, 'midiOutLongMsg', 8, MMSYSERR_INVALHANDLE);
  fixed(210, 'midiOutReset', 2, MMSYSERR_INVALHANDLE);
  fixed(211, 'midiOutGetVolume', 6, MMSYSERR_NOTSUPPORTED);
  fixed(212, 'midiOutSetVolume', 6, MMSYSERR_NOTSUPPORTED);
  fixed(213, 'midiOutCachePatches', 10, MMSYSERR_NOTSUPPORTED);
  fixed(214, 'midiOutCacheDrumPatches', 10, MMSYSERR_NOTSUPPORTED);
  fixed(215, 'midiOutGetID', 6, MMSYSERR_INVALHANDLE);
  fixed(216, 'midiOutMessage', 12, MMSYSERR_INVALHANDLE);

  // MIDI input
  fixed(301, 'midiInGetNumDevs', 0, 0);
  fixed(302, 'midiInGetDevCaps', 8, MMSYSERR_BADDEVICEID);
  mm.register('midiInGetErrorText', 8, () => { clearText(2); return 0; }, 303);
  fixed(304, 'midiInOpen', 18, MMSYSERR_BADDEVICEID);
  fixed(305, 'midiInClose', 2, MMSYSERR_INVALHANDLE);
  fixed(306, 'midiInPrepareHeader', 8, MMSYSERR_INVALHANDLE);
  fixed(307, 'midiInUnprepareHeader', 8, MMSYSERR_INVALHANDLE);
  fixed(308, 'midiInAddBuffer', 8, MMSYSERR_INVALHANDLE);
  fixed(309, 'midiInStart', 2, MMSYSERR_INVALHANDLE);
  fixed(310, 'midiInStop', 2, MMSYSERR_INVALHANDLE);
  fixed(311, 'midiInReset', 2, MMSYSERR_INVALHANDLE);
  fixed(312, 'midiInGetID', 6, MMSYSERR_INVALHANDLE);
  fixed(313, 'midiInMessage', 12, MMSYSERR_INVALHANDLE);

  // Auxiliary audio
  fixed(350, 'auxGetNumDevs', 0, 0);
  fixed(351, 'auxGetDevCaps', 8, MMSYSERR_BADDEVICEID);
  fixed(352, 'auxGetVolume', 6, MMSYSERR_BADDEVICEID);
  fixed(353, 'auxSetVolume', 6, MMSYSERR_BADDEVICEID);
  fixed(354, 'auxOutMessage', 12, MMSYSERR_BADDEVICEID);

  // Waveform output
  fixed(401, 'waveOutGetNumDevs', 0, 0);
  fixed(402, 'waveOutGetDevCaps', 8, MMSYSERR_BADDEVICEID);
  mm.register('waveOutGetErrorText', 8, () => { clearText(2); return 0; }, 403);
  fixed(404, 'waveOutOpen', 22, MMSYSERR_BADDEVICEID);
  fixed(405, 'waveOutClose', 2, MMSYSERR_INVALHANDLE);
  fixed(406, 'waveOutPrepareHeader', 8, MMSYSERR_INVALHANDLE);
  fixed(407, 'waveOutUnprepareHeader', 8, MMSYSERR_INVALHANDLE);
  fixed(408, 'waveOutWrite', 8, MMSYSERR_INVALHANDLE);
  fixed(409, 'waveOutPause', 2, MMSYSERR_INVALHANDLE);
  fixed(410, 'waveOutRestart', 2, MMSYSERR_INVALHANDLE);
  fixed(411, 'waveOutReset', 2, MMSYSERR_INVALHANDLE);
  fixed(412, 'waveOutGetPosition', 8, MMSYSERR_INVALHANDLE);
  fixed(413, 'waveOutGetPitch', 6, MMSYSERR_INVALHANDLE);
  fixed(414, 'waveOutSetPitch', 6, MMSYSERR_INVALHANDLE);
  fixed(415, 'waveOutGetVolume', 6, MMSYSERR_NOTSUPPORTED);
  fixed(416, 'waveOutSetVolume', 6, MMSYSERR_NOTSUPPORTED);
  fixed(417, 'waveOutGetPlaybackRate', 6, MMSYSERR_INVALHANDLE);
  fixed(418, 'waveOutSetPlaybackRate', 6, MMSYSERR_INVALHANDLE);
  fixed(419, 'waveOutBreakLoop', 2, MMSYSERR_INVALHANDLE);
  fixed(420, 'waveOutGetID', 6, MMSYSERR_INVALHANDLE);
  fixed(421, 'waveOutMessage', 12, MMSYSERR_INVALHANDLE);

  // Waveform input
  fixed(501, 'waveInGetNumDevs', 0, 0);
  fixed(502, 'waveInGetDevCaps', 8, MMSYSERR_BADDEVICEID);
  mm.register('waveInGetErrorText', 8, () => { clearText(2); return 0; }, 503);
  fixed(504, 'waveInOpen', 22, MMSYSERR_BADDEVICEID);
  fixed(505, 'waveInClose', 2, MMSYSERR_INVALHANDLE);
  fixed(506, 'waveInPrepareHeader', 8, MMSYSERR_INVALHANDLE);
  fixed(507, 'waveInUnprepareHeader', 8, MMSYSERR_INVALHANDLE);
  fixed(508, 'waveInAddBuffer', 8, MMSYSERR_INVALHANDLE);
  fixed(509, 'waveInStart', 2, MMSYSERR_INVALHANDLE);
  fixed(510, 'waveInStop', 2, MMSYSERR_INVALHANDLE);
  fixed(511, 'waveInReset', 2, MMSYSERR_INVALHANDLE);
  fixed(512, 'waveInGetPosition', 8, MMSYSERR_INVALHANDLE);
  fixed(513, 'waveInGetID', 6, MMSYSERR_INVALHANDLE);
  fixed(514, 'waveInMessage', 12, MMSYSERR_INVALHANDLE);

  // Timers
  // timeGetSystemTime(lpTime, uSize) — MMTIME: wType(2), ms(4)
  mm.register('timeGetSystemTime', 6, () => {
    const lpTime = emu.readArg16FarPtr(2);
    if (lpTime) {
      emu.memory.writeU16(lpTime, TIME_MS);
      emu.memory.writeU32(lpTime + 2, now());
    }
    return TIMERR_NOERROR;
  }, 601);
  fixed(602, 'timeSetEvent', 14, 0); // 0 = no timer created
  fixed(603, 'timeKillEvent', 2, TIMERR_NOCANDO);
  // timeGetDevCaps(lpTimeCaps, uSize) — TIMECAPS: wPeriodMin(2), wPeriodMax(2)
  mm.register('timeGetDevCaps', 6, () => {
    const lpCaps = emu.readArg16FarPtr(2);
    if (!lpCaps) return TIMERR_NOCANDO;
    emu.memory.writeU16(lpCaps, 1);
    emu.memory.writeU16(lpCaps + 2, 0xFFFF);
    return TIMERR_NOERROR;
  }, 604);
  fixed(605, 'timeBeginPeriod', 2, TIMERR_NOERROR);
  fixed(606, 'timeEndPeriod', 2, TIMERR_NOERROR);
  mm.register('timeGetTime', 0, now, 607);

  // MCI
  fixed(701, 'mciSendCommand', 12, MCIERR_DEVICE_NOT_INSTALLED);
  mm.register('mciSendString', 12, () => {
    const [, lpReturn, uLength] = emu.readPascalArgs16([4, 4, 2, 2]);
    if (lpReturn && uLength) emu.memory.writeU8(emu.resolveFarPtr(lpReturn), 0);
    return MCIERR_DEVICE_NOT_INSTALLED;
  }, 702);
  fixed(703, 'mciGetDeviceID', 4, 0);
  mm.register('mciGetErrorString', 10, () => { clearText(2); return 0; }, 706);
  fixed(712, 'mciExecute', 4, 0);
  fixed(714, 'mciSetYieldProc', 10, 0);
  fixed(715, 'mciGetDeviceIDFromElementID', 8, 0);
  fixed(716, 'mciGetYieldProc', 6, 0);
  fixed(717, 'mciGetCreatorTask', 2, 0);

  // Installable drivers
  fixed(1100, 'DrvOpen', 12, 0);
  fixed(1101, 'DrvClose', 10, 0);
  fixed(1102, 'DrvSendMessage', 12, MCIERR_INVALID_DEVICE_ID);
  fixed(1103, 'DrvGetModuleHandle', 2, 0);
  fixed(1104, 'DrvDefDriverProc', 16, 0);

  // Multimedia file I/O
  fixed(1210, 'mmioOpen', 12, 0);
  fixed(1211, 'mmioClose', 4, MMSYSERR_INVALHANDLE);
  fixed(1212, 'mmioRead', 10, -1);
  fixed(1213, 'mmioWrite', 10, -1);
  fixed(1214, 'mmioSeek', 8, -1);
  fixed(1215, 'mmioGetInfo', 8, MMSYSERR_INVALHANDLE);
  fixed(1216, 'mmioSetInfo', 8, MMSYSERR_INVALHANDLE);
  fixed(1217, 'mmioSetBuffer', 12, MMSYSERR_INVALHANDLE);
  fixed(1218, 'mmioFlush', 4, MMSYSERR_INVALHANDLE);
  fixed(1219, 'mmioAdvance', 8, MMSYSERR_INVALHANDLE);
  // mmioStringToFOURCC(sz, uFlags) — pads with spaces to four characters
  mm.register('mmioStringToFOURCC', 6, () => {
    const [sz, flags] = emu.readPascalArgs16([4, 2]);
    const MMIO_TOUPPER = 0x0010;
    let s = sz ? emu.memory.readCString(emu.resolveFarPtr(sz)) : '';
    if (flags & MMIO_TOUPPER) s = s.toUpperCase();
    s = s.padEnd(4, ' ');
    return (s.charCodeAt(0) | (s.charCodeAt(1) << 8) | (s.charCodeAt(2) << 16) | (s.charCodeAt(3) << 24)) >>> 0;
  }, 1220);
  fixed(1221, 'mmioInstallIOProc', 12, 0);
  fixed(1222, 'mmioSendMessage', 12, 0);
  fixed(1223, 'mmioDescend', 12, MMSYSERR_INVALHANDLE);
  fixed(1224, 'mmioAscend', 8, MMSYSERR_INVALHANDLE);
  fixed(1225, 'mmioCreateChunk', 8, MMSYSERR_INVALHANDLE);
  fixed(1226, 'mmioRename', 16, MMSYSERR_NOTSUPPORTED);
}
