import type { Emulator } from '../../emulator';
import { PRIMARY_MONITOR, SIZEOF_RECT } from '../types';
import { TASKBAR_HEIGHT } from './show-window';

/** There is one screen */
const MONITOR = PRIMARY_MONITOR, MONITORINFOF_PRIMARY = 1, DEVICE_NAME = '\\\\.\\DISPLAY1';
const MONITOR_DEFAULTTONULL = 0;
const INFO = { monitor: 4, work: 20, flags: 36, device: 40 };

/** The part of the screen that the task bar leaves to windows */
export const workArea = (emu: Emulator): [number, number, number, number] => [0, 0, emu.screenWidth, emu.screenHeight - TASKBAR_HEIGHT];

export function registerMonitors(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL'), { memory } = emu;
  const writeRect = (at: number, rect: number[]) => rect.forEach((value, i) => memory.writeU32(at + i * 4, value >>> 0));
  const onScreen = (left: number, top: number, right: number, bottom: number) => right > 0 && bottom > 0 && left < emu.screenWidth && top < emu.screenHeight;
  const or = (inside: boolean, flags: number) => (inside || flags !== MONITOR_DEFAULTTONULL ? MONITOR : 0);

  user32.register('MonitorFromWindow', 2, () => MONITOR);
  user32.register('MonitorFromPoint', 3, () => {
    const [x, y] = [emu.readArg(0) | 0, emu.readArg(1) | 0];
    return or(onScreen(x, y, x + 1, y + 1), emu.readArg(2));
  });
  user32.register('MonitorFromRect', 2, () => {
    const [left, top, right, bottom] = [0, 4, 8, 12].map(offset => memory.readI32(emu.readArg(0) + offset));
    return or(onScreen(left, top, right, bottom), emu.readArg(1));
  });

  for (const wide of [false, true]) {
    user32.register(`GetMonitorInfo${wide ? 'W' : 'A'}`, 2, () => { // (monitor, MONITORINFO or MONITORINFOEX)
      const at = emu.readArg(1);
      if (!at || emu.readArg(0) !== MONITOR) return 0;
      writeRect(at + INFO.monitor, [0, 0, emu.screenWidth, emu.screenHeight]);
      writeRect(at + INFO.work, workArea(emu));
      memory.writeU32(at + INFO.flags, MONITORINFOF_PRIMARY);
      if (memory.readU32(at) <= INFO.device) return 1;
      if (wide) memory.writeUTF16String(at + INFO.device, DEVICE_NAME); else memory.writeCString(at + INFO.device, DEVICE_NAME);
      return 1;
    });
  }

  user32.register('EnumDisplayMonitors', 4, () => { // (dc, clip, callback, data)
    const [, clip, callback, data] = [0, 1, 2, 3].map(i => emu.readArg(i));
    if (!callback) return 0;
    if (clip && !onScreen(...[0, 4, 8, 12].map(offset => memory.readI32(clip + offset)) as [number, number, number, number])) return 1;
    const rect = emu.allocHeap(SIZEOF_RECT);
    writeRect(rect, [0, 0, emu.screenWidth, emu.screenHeight]);
    return emu.tailCall(callback, [MONITOR, emu.readArg(0), rect, data], goOn => (goOn ? 1 : 0));
  });
}
