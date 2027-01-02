import type { Emulator } from '../../emulator';
import { Movie } from '../amstream/movie';
import { sendText } from './command-strings';
import * as mci from './constants';
import type { MciDevice } from './device';
import { VideoDevice, WaveDevice } from './media';
import { Sequencer } from './sequencer';

const BREAK_POLL_MS = 20, VK_CANCEL = 3;
/** Names of the installed devices, and the files that belong to them */
const DEVICES: { type: number; name: string; files: RegExp }[] = [
  { type: mci.MCI_DEVTYPE_WAVEFORM_AUDIO, name: 'WaveAudio', files: /\.wav$/i },
  { type: mci.MCI_DEVTYPE_SEQUENCER, name: 'Sequencer', files: /\.(mid|midi|rmi)$/i },
  { type: mci.MCI_DEVTYPE_DIGITAL_VIDEO, name: 'AVIVideo', files: /\.avi$/i },
];
const GENERAL_NAMES: Record<string, number> = { digitalvideo: mci.MCI_DEVTYPE_DIGITAL_VIDEO };

interface OpenDevice {
  device: MciDevice;
  /** What commands call it */
  name: string;
  file: string;
  /** The window that waits for the MM_MCINOTIFY of a command under way */
  notify: number;
  /** Goes on with the thread that waits for the command (MCI_WAIT) */
  release: (() => void) | null;
  /** The key that ends such a wait; 0 for none */
  breakKey: number;
  /** Opened for a single command */
  temporary: boolean;
}

export interface OpenRequest {
  /** Number or name of the type; empty to go by the name of the file */
  type: number | string;
  file: string;
  alias: string;
  style: number | null;
  parent: number;
  temporary?: boolean;
}

/** An MCIERR_*, or 0 */
export type Outcome = number | Promise<number>;

/** The Media Control Interface: wave files, MIDI files and films */
export class Mci {
  private readonly devices = new Map<number, OpenDevice>();
  private lastId = 0;

  constructor(readonly emu: Emulator) {}

  typeOf(type: number | string, file: string): number | null {
    if (typeof type === 'number') return DEVICES.find(entry => entry.type === type)?.type ?? null;
    const name = type.toLowerCase();
    if (type) return DEVICES.find(entry => entry.name.toLowerCase() === name)?.type ?? GENERAL_NAMES[name] ?? null;
    return DEVICES.find(({ files }) => files.test(file))?.type ?? null;
  }
  find(name: string): number {
    const wanted = name.toLowerCase();
    for (const [id, open] of this.devices) if (open.name.toLowerCase() === wanted) return id;
    return 0;
  }
  get(id: number): OpenDevice | undefined { return this.devices.get(id); }
  get ids(): number[] { return [...this.devices.keys()]; }

  notifyWindow(id: number, hwnd: number, result: number): void {
    if (hwnd) this.emu.postMessage(hwnd, mci.MM_MCINOTIFY, result, id);
  }
  /** End the command under way */
  private finish(id: number, result: number): void {
    const open = this.devices.get(id);
    if (!open) return;
    const { notify, release } = open;
    open.notify = 0;
    open.release = null;
    this.notifyWindow(id, notify, result);
    release?.();
    if (open.temporary && result === mci.MCI_NOTIFY_SUCCESSFUL) this.execute(id, mci.MCI_CLOSE, 0, 0, false);
  }

  /** `opened` gets the number of the device */
  open({ type, file, alias, style, parent, temporary = false }: OpenRequest, opened: (id: number) => void): Outcome {
    const { emu } = this, kind = this.typeOf(type, file);
    if (kind === null) return !type && file ? mci.MCIERR_EXTENSION_NOT_FOUND : mci.MCIERR_DEVICE_NOT_INSTALLED;
    if (alias && this.find(alias)) return mci.MCIERR_DUPLICATE_ALIAS;
    const path = file && emu.resolvePath(file), found = file ? emu.fs.findFile(path, emu.additionalFiles) : null;
    if (file && !found) return mci.MCIERR_FILE_NOT_FOUND;
    const load = async (): Promise<MciDevice | null> => {
      const data = found && await emu.fs.fetchFileData(found, emu.additionalFiles, path);
      if (found && !data) return null;
      if (kind === mci.MCI_DEVTYPE_SEQUENCER) return Sequencer.open(emu, data);
      const movie = data ? Movie.open(emu, data, true) : Movie.empty();
      if (!movie) return null;
      return kind === mci.MCI_DEVTYPE_DIGITAL_VIDEO ? new VideoDevice(emu, movie, style, parent, file) : new WaveDevice(emu, movie);
    };
    return load().catch(() => null).then(device => {
      if (!device) return mci.MCIERR_INVALID_FILE;
      const typeName = DEVICES.find(entry => entry.type === kind)!.name;
      this.devices.set(++this.lastId, { device, name: alias || file || typeName, file: path, notify: 0, release: null, breakKey: VK_CANCEL, temporary });
      opened(this.lastId);
      return 0;
    });
  }

  /** A command to a device that is open; `params` is the address of its parameter block */
  send(id: number, command: number, flags: number, params: number, wide: boolean): Outcome {
    if (command === mci.MCI_PLAY) return this.play(id, flags, params);
    const error = this.execute(id, command, flags, params, wide);
    if (!error && flags & mci.MCI_NOTIFY && params) this.notifyWindow(id, this.emu.memory.readU32(params), mci.MCI_NOTIFY_SUCCESSFUL);
    return error;
  }

  private play(id: number, flags: number, params: number): Outcome { // MCI_PLAY_PARMS: callback, from, to
    const { memory } = this.emu, open = this.devices.get(id);
    if (!open) return mci.MCIERR_INVALID_DEVICE_ID;
    const valueOf = (flag: number, offset: number): number | null => (flags & flag && params ? memory.readU32(params + offset) : null);
    const { notify, release } = open;
    const error = open.device.play(valueOf(mci.MCI_FROM, 4), valueOf(mci.MCI_TO, 8), () => this.finish(id, mci.MCI_NOTIFY_SUCCESSFUL), flags);
    if (error) return error;
    this.notifyWindow(id, notify, flags & mci.MCI_NOTIFY ? mci.MCI_NOTIFY_SUPERSEDED : mci.MCI_NOTIFY_ABORTED);
    release?.();
    open.notify = flags & mci.MCI_NOTIFY && params ? memory.readU32(params) : 0;
    open.release = null;
    return flags & mci.MCI_WAIT ? this.wait(open) : 0;
  }

  /** Until the command under way ends, or the user presses the key that ends the wait */
  private wait(open: OpenDevice): Promise<number> {
    return new Promise(resolve => {
      const timer = setInterval(() => {
        if (this.emu.halted || (open.breakKey && this.emu.keyStates.has(open.breakKey))) done();
      }, BREAK_POLL_MS);
      const done = (): void => {
        clearInterval(timer);
        if (open.release === done) open.release = null;
        resolve(0);
      };
      open.release = done;
    });
  }

  /** Run a command that is done at once */
  private execute(id: number, command: number, flags: number, params: number, wide: boolean): number {
    const { memory } = this.emu, open = this.devices.get(id);
    if (!open) return mci.MCIERR_INVALID_DEVICE_ID;
    const { device } = open;
    const giveValue = (value: number | undefined): number => {
      if (value === undefined) return mci.MCIERR_UNSUPPORTED_FUNCTION;
      memory.writeU32(params + 4, value);
      return 0;
    };
    switch (command) {
      case mci.MCI_CLOSE:
      case mci.MCI_STOP:
        device.stop();
        if (command === mci.MCI_CLOSE) open.temporary = false;
        this.finish(id, mci.MCI_NOTIFY_ABORTED);
        if (command === mci.MCI_STOP) return 0;
        device.close();
        this.devices.delete(id);
        return 0;
      case mci.MCI_PAUSE: device.pause(); return 0;
      case mci.MCI_RESUME: return device.play(null, null, () => this.finish(id, mci.MCI_NOTIFY_SUCCESSFUL), 0);
      case mci.MCI_SEEK: { // MCI_SEEK_PARMS: callback, to
        const error = device.seek(flags, params && flags & mci.MCI_TO ? memory.readU32(params + 4) : 0);
        if (!error) this.finish(id, mci.MCI_NOTIFY_ABORTED);
        return error;
      }
      case mci.MCI_BREAK: // MCI_BREAK_PARMS: callback, key, window
        if (flags & mci.MCI_BREAK_OFF) open.breakKey = 0;
        else if (!params) return mci.MCIERR_NULL_PARAMETER_BLOCK;
        else if (flags & mci.MCI_BREAK_KEY) open.breakKey = memory.readU32(params + 4);
        return 0;
      case mci.MCI_SET: { // MCI_SET_PARMS: callback, time format, audio
        if (!params) return mci.MCIERR_NULL_PARAMETER_BLOCK;
        if (flags & (mci.MCI_SET_DOOR_OPEN | mci.MCI_SET_DOOR_CLOSED)) return mci.MCIERR_UNSUPPORTED_FUNCTION;
        const error = flags & mci.MCI_SET_TIME_FORMAT ? device.setTimeFormat(memory.readU32(params + 4)) : 0;
        if (error || !(flags & (mci.MCI_SET_ON | mci.MCI_SET_OFF))) return error;
        if (flags & mci.MCI_SET_AUDIO) device.enable?.(true, !!(flags & mci.MCI_SET_ON));
        if (flags & mci.MCI_SET_VIDEO) device.enable?.(false, !!(flags & mci.MCI_SET_ON));
        return 0;
      }
      case mci.MCI_STATUS: // MCI_STATUS_PARMS: callback, result, item, track
        if (!params) return mci.MCIERR_NULL_PARAMETER_BLOCK;
        if (!(flags & mci.MCI_STATUS_ITEM)) return mci.MCIERR_MISSING_PARAMETER;
        return giveValue(device.status(memory.readU32(params + 8), !!(flags & mci.MCI_STATUS_START)));
      case mci.MCI_GETDEVCAPS: // MCI_GETDEVCAPS_PARMS: callback, result, item
        return params ? giveValue(device.caps[memory.readU32(params + 8)]) : mci.MCIERR_NULL_PARAMETER_BLOCK;
      case mci.MCI_INFO: // MCI_INFO_PARMS: callback, text, size
        if (!params) return mci.MCIERR_NULL_PARAMETER_BLOCK;
        if (flags & mci.MCI_INFO_PRODUCT) return this.giveText(params, device.product, wide);
        if (flags & mci.MCI_INFO_FILE) return this.giveText(params, open.file, wide);
        return mci.MCIERR_MISSING_PARAMETER;
      default: return device.command?.(command, flags, params, wide) ?? mci.MCIERR_UNSUPPORTED_FUNCTION;
    }
  }

  private giveText(params: number, text: string, wide: boolean): number {
    const { memory } = this.emu, out = memory.readU32(params + 4), size = memory.readU32(params + 8);
    if (!out || text.length >= size) return mci.MCIERR_PARAM_OVERFLOW;
    if (wide) memory.writeUTF16String(out, text); else memory.writeCString(out, text);
    return 0;
  }

  systemInfo(id: number, flags: number, params: number, wide: boolean): number { // MCI_SYSINFO_PARMS: callback, result, size, number, type
    if (!params) return mci.MCIERR_NULL_PARAMETER_BLOCK;
    const { memory } = this.emu, type = memory.readU32(params + 16), isOfType = (each: number) => !type || each === type;
    const names = flags & mci.MCI_SYSINFO_OPEN
      ? [...this.devices.values()].filter(open => isOfType(open.device.type)).map(open => open.name)
      : DEVICES.filter(entry => isOfType(entry.type)).map(entry => entry.name);
    if (flags & mci.MCI_SYSINFO_QUANTITY) {
      memory.writeU32(memory.readU32(params + 4), names.length);
      return 0;
    }
    if (flags & mci.MCI_SYSINFO_INSTALLNAME) {
      const open = this.devices.get(id);
      return open ? this.giveText(params, DEVICES.find(entry => entry.type === open.device.type)!.name, wide) : mci.MCIERR_INVALID_DEVICE_ID;
    }
    if (!(flags & mci.MCI_SYSINFO_NAME)) return mci.MCIERR_MISSING_PARAMETER;
    const name = names[memory.readU32(params + 12) - 1]; // counted from 1
    return name === undefined ? mci.MCIERR_OUTOFRANGE : this.giveText(params, name, wide);
  }
}

export function registerMci(emu: Emulator): void {
  const winmm = emu.registerDll('WINMM.DLL'), { memory } = emu, control = new Mci(emu);
  const readString = (address: number, wide: boolean): string => {
    if (!address) return '';
    return wide ? memory.readUTF16String(address) : memory.readCString(address);
  };
  /** Answer an API call, after a wait when there is one */
  const answer = (outcome: Outcome, then = (error: number): number => error): number | undefined => {
    if (typeof outcome === 'number') return then(outcome);
    const complete = emu.suspendCall();
    void outcome.then(error => complete(() => then(error)));
    return undefined;
  };

  const open = (flags: number, params: number, wide: boolean): number | undefined => { // MCI_OPEN_PARMS: callback, id, type, element, alias, style, parent
    const [callback, , typeAt, fileAt, aliasAt, style, parent] = Array.from({ length: 7 }, (_, i) => (i < 5 || flags & (mci.MCI_DGV_OPEN_WS | mci.MCI_DGV_OPEN_PARENT) ? memory.readU32(params + i * 4) : 0));
    let type: number | string = '', file = flags & mci.MCI_OPEN_ELEMENT ? readString(fileAt, wide) : '';
    if (flags & mci.MCI_OPEN_TYPE) type = flags & mci.MCI_OPEN_TYPE_ID ? typeAt & 0xFFFF : readString(typeAt, wide);
    if (typeof type === 'string' && !file && control.typeOf(type, '') === null && control.typeOf('', type) !== null) { file = type; type = ''; }
    let id = 0;
    return answer(control.open({
      type, file, alias: flags & mci.MCI_OPEN_ALIAS ? readString(aliasAt, wide) : '',
      style: flags & mci.MCI_DGV_OPEN_WS ? style : null, parent: flags & mci.MCI_DGV_OPEN_PARENT ? parent : 0,
    }, opened => { id = opened; }), error => {
      if (error) return error;
      memory.writeU32(params + 4, id);
      if (flags & mci.MCI_NOTIFY) control.notifyWindow(id, callback, mci.MCI_NOTIFY_SUCCESSFUL);
      return 0;
    });
  };

  const sendCommand = (wide: boolean) => (): number | undefined => { // mciSendCommand(id, command, flags, params)
    const [id, command, flags, params] = [0, 1, 2, 3].map(i => emu.readArg(i));
    if (command === mci.MCI_OPEN) return params ? open(flags, params, wide) : mci.MCIERR_NULL_PARAMETER_BLOCK;
    if (command === mci.MCI_SYSINFO) return control.systemInfo(id, flags, params, wide);
    if (id !== mci.MCI_ALL_DEVICE_ID) return answer(control.send(id, command, flags, params, wide));
    if (![mci.MCI_CLOSE, mci.MCI_STOP, mci.MCI_PAUSE, mci.MCI_RESUME].includes(command)) return mci.MCIERR_CANNOT_USE_ALL;
    for (const each of control.ids) control.send(each, command, flags, params, wide);
    return 0;
  };
  const sendString = (wide: boolean) => (): number | undefined => { // mciSendString(command, result, characters, window)
    const [command, out, size, callback] = [0, 1, 2, 3].map(i => emu.readArg(i));
    let text = '';
    if (out && size) memory.writeU8(out, 0);
    return answer(sendText(control, readString(command, wide), callback, result => { text = result; }), error => {
      if (!out || !size) return error;
      const shown = text.slice(0, size - 1);
      if (wide) memory.writeUTF16String(out, shown); else memory.writeCString(out, shown);
      return error || (shown === text ? 0 : mci.MCIERR_PARAM_OVERFLOW);
    });
  };
  const errorString = (wide: boolean) => (): number => { // mciGetErrorString(error, text, characters)
    const text = mci.MCI_ERROR_TEXTS[emu.readArg(0)], out = emu.readArg(1), size = emu.readArg(2);
    if (text === undefined || !out || !size) return 0;
    if (wide) memory.writeUTF16String(out, text.slice(0, size - 1)); else memory.writeCString(out, text.slice(0, size - 1));
    return 1;
  };
  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    winmm.register(`mciGetDeviceID${suffix}`, 1, () => control.find(readString(emu.readArg(0), wide)));
    winmm.register(`mciSendCommand${suffix}`, 4, sendCommand(wide));
    winmm.register(`mciSendString${suffix}`, 4, sendString(wide));
    winmm.register(`mciGetErrorString${suffix}`, 3, errorString(wide));
  }
  winmm.register('mciExecute', 1, () => answer(sendText(control, readString(emu.readArg(0), false), 0, () => {}), error => (error ? 0 : 1)));
}
