import type { Win32Dll } from '../emulator';

const MMSYSERR_BADDEVICEID = 2, MMSYSERR_INVALHANDLE = 5;

/** The mixer API of a PC whose sound device has no mixer */
export function registerMixer(winmm: Win32Dll): void {
  winmm.register('mixerGetNumDevs', 0, () => 0);
  for (const name of ['mixerGetDevCapsA', 'mixerGetDevCapsW']) winmm.register(name, 3, () => MMSYSERR_BADDEVICEID);
  winmm.register('mixerOpen', 5, () => MMSYSERR_BADDEVICEID);
  winmm.register('mixerClose', 1, () => MMSYSERR_INVALHANDLE);
  winmm.register('mixerGetID', 3, () => MMSYSERR_INVALHANDLE);
  for (const name of [
    'mixerGetLineInfoA', 'mixerGetLineInfoW', 'mixerGetLineControlsA', 'mixerGetLineControlsW',
    'mixerGetControlDetailsA', 'mixerGetControlDetailsW', 'mixerSetControlDetails',
  ]) winmm.register(name, 3, () => MMSYSERR_INVALHANDLE);
}
