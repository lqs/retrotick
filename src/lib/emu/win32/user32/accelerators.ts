import type { Emulator } from '../../emulator';
import type { AccelEntry } from '../../../pe/types';
import { SC_SIZE, VK_CONTROL, VK_MENU, VK_SHIFT, WM_CHAR, WM_COMMAND, WM_KEYDOWN, WM_SYSCHAR, WM_SYSCOMMAND, WM_SYSKEYDOWN } from '../types';

/** ACCEL: flags (byte), key, command */
const SIZEOF_ACCEL = 6, ACCEL_KEY = 2, ACCEL_CMD = 4, LAST_ENTRY = 0x80;

const FVIRTKEY = 0x01, FSHIFT = 0x04, FCONTROL = 0x08, FALT = 0x10;

/** The command that a key stands for in a table, and the message it is sent with */
export function acceleratorCommand(emu: Emulator, table: number, message: number, key: number): { message: number; command: number } | null {
  const isKey = message === WM_KEYDOWN || message === WM_SYSKEYDOWN, isChar = message === WM_CHAR || message === WM_SYSCHAR;
  if (!isKey && !isChar) return null;
  const down = (flag: number, vk: number, flags: number) => !!(flags & flag) === emu.isKeyDown(vk);
  const found = emu.handles.get<{ entries?: AccelEntry[] }>(table)?.entries?.find(({ fVirt, key: wanted }) => wanted === key && (fVirt & FVIRTKEY
    ? isKey && down(FSHIFT, VK_SHIFT, fVirt) && down(FCONTROL, VK_CONTROL, fVirt) && down(FALT, VK_MENU, fVirt)
    // Of a character only the Alt state counts, the others are part of it
    : isChar && !!(fVirt & FALT) === (message === WM_SYSCHAR)));
  // Commands of the window menu go out as WM_SYSCOMMAND
  return found ? { message: found.cmd >= SC_SIZE ? WM_SYSCOMMAND : WM_COMMAND, command: found.cmd } : null;
}

/** Accelerator tables that a program makes itself */
export function registerAccelerators(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL'), { memory } = emu;
  const create = () => { // (entries, count)
    const from = emu.readArg(0);
    const entries = Array.from({ length: Math.max(0, emu.readArg(1) | 0) }, (_, i): AccelEntry => {
      const at = from + i * SIZEOF_ACCEL;
      return { fVirt: memory.readU8(at) & ~LAST_ENTRY, key: memory.readU16(at + ACCEL_KEY), cmd: memory.readU16(at + ACCEL_CMD), keyName: '' };
    });
    return entries.length ? emu.handles.alloc('accel', { entries }) : 0;
  };
  const copy = () => { // (table, entries, count); without a buffer the number of entries
    const entries = emu.handles.get<{ entries?: AccelEntry[] }>(emu.readArg(0))?.entries ?? [], to = emu.readArg(1);
    if (!to) return entries.length;
    const part = entries.slice(0, Math.max(0, emu.readArg(2) | 0));
    part.forEach(({ fVirt, key, cmd }, i) => {
      const at = to + i * SIZEOF_ACCEL;
      memory.writeU16(at, fVirt & ~LAST_ENTRY);
      memory.writeU16(at + ACCEL_KEY, key);
      memory.writeU16(at + ACCEL_CMD, cmd);
    });
    return part.length;
  };
  for (const suffix of ['A', 'W']) {
    user32.register(`CreateAcceleratorTable${suffix}`, 2, create);
    user32.register(`CopyAcceleratorTable${suffix}`, 3, copy);
  }
  user32.register('DestroyAcceleratorTable', 1, () => (emu.handles.free(emu.readArg(0)), 1));
}
