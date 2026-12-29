import type { Emulator } from '../../emulator';
import { ComClass } from '../com-class';
import type { ComMethods } from '../com-object';
import * as c from './constants';
import { DEVICE_ARGS, createDevice, deviceMethods, writeDeviceInstance, type Device } from './device';

interface DirectInput { references: number; wide: boolean }

// Stack arguments of the IDirectInput7 methods
const DIRECTINPUT_ARGS = [3, 1, 1, 4, 5, 2, 3, 3, 4, 5];
const DEVICE_KINDS: Record<number, Device['kind']> = {
  [c.GUID_SYSMOUSE]: 'mouse', [c.GUID_SYSMOUSE_EM]: 'mouse',
  [c.GUID_SYSKEYBOARD]: 'keyboard', [c.GUID_SYSKEYBOARD_EM]: 'keyboard',
};
const DEVICE_TYPES = [[c.DIDEVTYPE_MOUSE, 'mouse'], [c.DIDEVTYPE_KEYBOARD, 'keyboard']] as const;

function directInputMethods(emu: Emulator, devices: ComClass<Device>) {
  const { memory } = emu;
  const kindOf = (guid: number): Device['kind'] | undefined => guid ? DEVICE_KINDS[memory.readU32(guid)] : undefined;

  const createDeviceObject = (wide: boolean, out: number): number => {
    const kind = kindOf(emu.readArg(1));
    if (!out) return c.DIERR_INVALIDPARAM;
    memory.writeU32(out, kind ? devices.create(createDevice(kind, wide)) : 0);
    return kind ? c.DI_OK : c.DIERR_DEVICENOTREG;
  };

  return (get: () => DirectInput): ComMethods => ({
    0: () => { // QueryInterface(this, iid, out)
      const iid = memory.readU32(emu.readArg(1)), known = c.IID_DIRECTINPUTS.includes(iid);
      if (known) {
        get().references++;
        if (iid) get().wide = c.IID_WIDE.includes(iid);
      }
      memory.writeU32(emu.readArg(2), known ? emu.readArg(0) : 0);
      return known ? c.DI_OK : c.E_NOINTERFACE;
    },
    1: () => ++get().references,
    2: () => (get().references = Math.max(0, get().references - 1)),
    3: () => createDeviceObject(get().wide, emu.readArg(2)), // CreateDevice(this, guid, out, outer)
    4: () => { // EnumDevices(this, type, callback, context, flags)
      const type = emu.readArg(1) & 0xFF, callback = emu.readArg(2), context = emu.readArg(3), { wide } = get();
      if (!callback) return c.DIERR_INVALIDPARAM;
      const size = 8 + 2 * c.SIZEOF_GUID + 2 * c.MAX_PATH * (wide ? 2 : 1) + c.SIZEOF_GUID + 4;
      const instance = emu.allocHeap(size);
      for (const [deviceType, kind] of DEVICE_TYPES) {
        if (type && type !== deviceType) continue;
        memory.fill(instance, size, 0);
        memory.writeU32(instance, size);
        writeDeviceInstance(emu, instance, kind, wide);
        if (emu.callCallback(callback, [instance, context]) === c.DIENUM_STOP) break;
      }
      return c.DI_OK;
    },
    5: () => kindOf(emu.readArg(1)) ? c.DI_OK : c.DIERR_DEVICENOTREG, // GetDeviceStatus(this, guid)
    6: () => c.DI_OK, // RunControlPanel(this, owner, flags)
    7: () => c.DI_OK, // Initialize(this, instance, version)
    8: () => c.DIERR_DEVICENOTREG, // FindDevice(this, class, name, out)
    9: () => createDeviceObject(c.IID_WIDE.includes(memory.readU32(emu.readArg(2))), emu.readArg(3)), // CreateDeviceEx(this, guid, iid, out, outer)
  });
}

/** DirectInput with the mouse and the keyboard; there are no game controllers */
export function registerDinput(emu: Emulator): void {
  const dinput = emu.registerDll('DINPUT.DLL');
  const devices = new ComClass<Device>(emu, 'IDirectInputDevice7', DEVICE_ARGS, deviceMethods(emu));
  const directInputs = new ComClass<DirectInput>(emu, 'IDirectInput7', DIRECTINPUT_ARGS, directInputMethods(emu, devices));

  const create = (wide: boolean, out: number): number => {
    if (!out) return c.DIERR_INVALIDPARAM;
    emu.memory.writeU32(out, directInputs.create({ references: 1, wide }));
    return c.DI_OK;
  };
  // DirectInputCreate(instance, version, out, outer)
  dinput.register('DirectInputCreateA', 4, () => create(false, emu.readArg(2)));
  dinput.register('DirectInputCreateW', 4, () => create(true, emu.readArg(2)));
  dinput.register('DirectInputCreateEx', 5, () => { // (instance, version, iid, out, outer)
    const iid = emu.memory.readU32(emu.readArg(2));
    return c.IID_DIRECTINPUTS.includes(iid) ? create(c.IID_WIDE.includes(iid), emu.readArg(3)) : c.E_NOINTERFACE;
  });
}
