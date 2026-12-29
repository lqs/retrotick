import type { Emulator } from '../../emulator';
import * as mci from './constants';
import { Sequencer, SEQUENCER_CAPS } from './sequencer';

interface OpenDevice {
  sequencer: Sequencer;
  /** The window that waits for the MM_MCINOTIFY of a command under way */
  notify: number;
  /** Goes on with the thread that waits for the command (MCI_WAIT) */
  release: (() => void) | null;
}

/** The Media Control Interface. The sequencer, which plays MIDI files, is the only device installed */
export function registerMci(emu: Emulator): void {
  const winmm = emu.registerDll('WINMM.DLL'), { memory } = emu;
  const devices = new Map<number, OpenDevice>();
  let lastId = 0;

  const notifyWindow = (id: number, hwnd: number, result: number): void => {
    if (hwnd) emu.postMessage(hwnd, mci.MM_MCINOTIFY, result, id);
  };
  /** End the command under way */
  const finish = (id: number, device: OpenDevice, result: number): void => {
    const { notify, release } = device;
    device.notify = 0;
    device.release = null;
    notifyWindow(id, notify, result);
    release?.();
  };

  const open = (flags: number, params: number, wide: boolean): number | undefined => { // MCI_OPEN_PARMS: callback, id, type, element, alias
    const readString = (address: number): string => (wide ? memory.readUTF16String(address) : memory.readCString(address));
    const type = memory.readU32(params + 8), element = memory.readU32(params + 12), callback = memory.readU32(params);
    const file = flags & mci.MCI_OPEN_ELEMENT && element ? readString(element) : '';
    const isSequencer = flags & mci.MCI_OPEN_TYPE
      ? (flags & mci.MCI_OPEN_TYPE_ID ? (type & 0xFFFF) === mci.MCI_DEVTYPE_SEQUENCER : readString(type).toLowerCase() === 'sequencer')
      : /\.(mid|midi|rmi)$/i.test(file);
    if (!isSequencer) return mci.MCIERR_DEVICE_NOT_INSTALLED;

    const path = file && emu.resolvePath(file), found = file ? emu.fs.findFile(path, emu.additionalFiles) : null;
    if (file && !found) return mci.MCIERR_FILE_NOT_FOUND;
    const complete = emu.suspendCall();
    const load = async (): Promise<Sequencer | null> => {
      const data = found && await emu.fs.fetchFileData(found, emu.additionalFiles, path);
      return found && !data ? null : Sequencer.open(emu, data);
    };
    void load().catch(() => null).then(sequencer => complete(() => {
      if (!sequencer) return mci.MCIERR_INVALID_FILE;
      devices.set(++lastId, { sequencer, notify: 0, release: null });
      memory.writeU32(params + 4, lastId);
      if (flags & mci.MCI_NOTIFY) notifyWindow(lastId, callback, mci.MCI_NOTIFY_SUCCESSFUL);
      return 0;
    }));
    return undefined;
  };

  const play = (id: number, device: OpenDevice, flags: number, params: number): number | undefined => { // MCI_PLAY_PARMS: callback, from, to
    const valueOf = (flag: number, offset: number): number | null => (flags & flag && params ? memory.readU32(params + offset) : null);
    const { notify, release } = device;
    const error = device.sequencer.play(valueOf(mci.MCI_FROM, 4), valueOf(mci.MCI_TO, 8), () => finish(id, device, mci.MCI_NOTIFY_SUCCESSFUL));
    if (error) return error;
    notifyWindow(id, notify, flags & mci.MCI_NOTIFY ? mci.MCI_NOTIFY_SUPERSEDED : mci.MCI_NOTIFY_ABORTED);
    release?.();
    device.notify = flags & mci.MCI_NOTIFY && params ? memory.readU32(params) : 0;
    device.release = null;
    if (!(flags & mci.MCI_WAIT)) return 0;
    const complete = emu.suspendCall();
    device.release = () => complete(() => 0);
    return undefined;
  };

  /** Run a command that is done at once */
  const execute = (id: number, device: OpenDevice, command: number, flags: number, params: number): number => {
    const { sequencer } = device;
    const giveValue = (value: number | undefined): number => {
      if (value === undefined) return mci.MCIERR_UNSUPPORTED_FUNCTION;
      memory.writeU32(params + 4, value);
      return 0;
    };
    switch (command) {
      case mci.MCI_CLOSE:
      case mci.MCI_STOP:
        sequencer.stop();
        finish(id, device, mci.MCI_NOTIFY_ABORTED);
        if (command === mci.MCI_CLOSE) devices.delete(id);
        return 0;
      case mci.MCI_PAUSE: sequencer.pause(); return 0;
      case mci.MCI_RESUME: return sequencer.play(null, null, () => finish(id, device, mci.MCI_NOTIFY_SUCCESSFUL));
      case mci.MCI_SEEK: { // MCI_SEEK_PARMS: callback, to
        const error = sequencer.seek(flags, params && flags & mci.MCI_TO ? memory.readU32(params + 4) : 0);
        if (!error) finish(id, device, mci.MCI_NOTIFY_ABORTED);
        return error;
      }
      case mci.MCI_SET: // MCI_SET_PARMS: callback, time format, audio
        if (!params) return mci.MCIERR_NULL_PARAMETER_BLOCK;
        return flags & mci.MCI_SET_TIME_FORMAT ? sequencer.setTimeFormat(memory.readU32(params + 4)) : 0;
      case mci.MCI_STATUS: // MCI_STATUS_PARMS: callback, result, item, track
        if (!params) return mci.MCIERR_NULL_PARAMETER_BLOCK;
        if (!(flags & mci.MCI_STATUS_ITEM)) return mci.MCIERR_MISSING_PARAMETER;
        return giveValue(sequencer.status(memory.readU32(params + 8), !!(flags & mci.MCI_STATUS_START)));
      case mci.MCI_GETDEVCAPS: // MCI_GETDEVCAPS_PARMS: callback, result, item
        return params ? giveValue(SEQUENCER_CAPS[memory.readU32(params + 8)]) : mci.MCIERR_NULL_PARAMETER_BLOCK;
      default: return mci.MCIERR_UNSUPPORTED_FUNCTION;
    }
  };

  const systemInfo = (flags: number, params: number): number => { // MCI_SYSINFO_PARMS: callback, result, size, number, type
    if (!params) return mci.MCIERR_NULL_PARAMETER_BLOCK;
    if (!(flags & mci.MCI_SYSINFO_QUANTITY)) return mci.MCIERR_UNSUPPORTED_FUNCTION;
    const type = memory.readU32(params + 16);
    memory.writeU32(memory.readU32(params + 4), !type || type === mci.MCI_DEVTYPE_SEQUENCER ? 1 : 0);
    return 0;
  };

  const sendCommand = (wide: boolean) => (): number | undefined => { // mciSendCommand(id, command, flags, params)
    const [id, command, flags, params] = [0, 1, 2, 3].map(i => emu.readArg(i));
    if (command === mci.MCI_OPEN) return params ? open(flags, params, wide) : mci.MCIERR_NULL_PARAMETER_BLOCK;
    if (command === mci.MCI_SYSINFO) return systemInfo(flags, params);
    if (id === mci.MCI_ALL_DEVICE_ID && [mci.MCI_CLOSE, mci.MCI_STOP, mci.MCI_PAUSE].includes(command)) {
      for (const [each, device] of devices) execute(each, device, command, flags, params);
      return 0;
    }
    const device = devices.get(id);
    if (!device) return mci.MCIERR_INVALID_DEVICE_ID;
    if (command === mci.MCI_PLAY) return play(id, device, flags, params);
    const error = execute(id, device, command, flags, params);
    if (!error && flags & mci.MCI_NOTIFY && params) notifyWindow(id, memory.readU32(params), mci.MCI_NOTIFY_SUCCESSFUL);
    return error;
  };
  winmm.register('mciGetDeviceIDA', 1, () => 0); // devices are not opened by name
  winmm.register('mciGetDeviceIDW', 1, () => 0);
  winmm.register('mciSendCommandA', 4, sendCommand(false));
  winmm.register('mciSendCommandW', 4, sendCommand(true));

  const errorString = (wide: boolean) => (): number => { // mciGetErrorString(error, text, characters)
    const text = mci.MCI_ERROR_TEXTS[emu.readArg(0)], out = emu.readArg(1), size = emu.readArg(2);
    if (text === undefined || !out || !size) return 0;
    if (wide) memory.writeUTF16String(out, text.slice(0, size - 1)); else memory.writeCString(out, text.slice(0, size - 1));
    return 1;
  };
  winmm.register('mciGetErrorStringA', 3, errorString(false));
  winmm.register('mciGetErrorStringW', 3, errorString(true));
}
