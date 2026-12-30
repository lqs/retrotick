import type { Emulator } from '../../emulator';
import type { AccelEntry } from '../../../pe/types';

/** ACCEL: flags (byte), key, command */
const SIZEOF_ACCEL = 6, ACCEL_KEY = 2, ACCEL_CMD = 4, LAST_ENTRY = 0x80;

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
