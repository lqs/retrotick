import type { Emulator } from '../../emulator';
import type { RawInputEvent } from '../../raw-input';
import type { ComMethods } from '../com-object';
import { keyName } from '../../key-translation';
import * as c from './constants';

// Stack arguments of the IDirectInputDevice7 methods
export const DEVICE_ARGS = [3, 1, 1, 2, 4, 3, 3, 1, 1, 3, 5, 2, 2, 3, 4, 2, 3, 4, 5, 4, 3, 2, 2, 4, 2, 1, 5, 5, 5];

const MOUSE_AXES = 3, MOUSE_BUTTONS = 3, KEYS = 256;
const AXIS_NAMES = ['X-axis', 'Y-axis', 'Wheel'];
const EXTENDED_KEY = 0x80, LPARAM_EXTENDED = 0x100;

/** A key, button or axis of a device */
interface Control { type: number; instance: number; name: string }
/** Where the program wants a control in the state it reads */
interface Slot { control: Control; offset: number }
interface Change { offset: number; data: number; time: number; sequence: number }

export interface Device {
  references: number;
  kind: 'mouse' | 'keyboard';
  wide: boolean;
  controls: Control[];
  slots: Slot[];
  stateSize: number;
  acquired: boolean;
  relative: boolean;
  /** Movement of each axis: since the last read, or in total for absolute axes */
  axes: number[];
  /** Movement away from an edge of the screen. A program stops its pointer there each time it reads,
   *  so this must not be added to the movement against the edge: it comes with the next read. */
  axesAfterEdge: (number | null)[];
  bufferSize: number;
  buffer: Change[];
  overflowed: boolean;
  event: number;
  listener: ((event: RawInputEvent) => void) | null;
}

const isAxis = (control: Control): boolean => (control.type & c.DIDFT_AXIS) !== 0;
const objectId = (control: Control): number => (control.type & 0xFF) | (control.instance << 8);

function createControls(kind: Device['kind']): Control[] {
  const controls: Control[] = [];
  if (kind === 'mouse') {
    for (let i = 0; i < MOUSE_AXES; i++) controls.push({ type: c.DIDFT_RELAXIS, instance: i, name: AXIS_NAMES[i] });
    for (let i = 0; i < MOUSE_BUTTONS; i++) controls.push({ type: c.DIDFT_PSHBUTTON, instance: MOUSE_AXES + i, name: `Button ${i}` });
    return controls;
  }
  for (let code = 1; code < KEYS; code++) {
    const extended = code & EXTENDED_KEY ? LPARAM_EXTENDED : 0;
    controls.push({ type: c.DIDFT_PSHBUTTON, instance: code, name: keyName(((code & ~EXTENDED_KEY) | extended) << 16) });
  }
  return controls;
}

export function createDevice(kind: Device['kind'], wide: boolean): Device {
  return {
    references: 1, kind, wide, controls: createControls(kind), slots: [], stateSize: 0, acquired: false, relative: true,
    axes: [0, 0, 0], axesAfterEdge: [null, null, null], bufferSize: 0, buffer: [], overflowed: false, event: 0, listener: null,
  };
}

/** Write a GUID given its first and its other three words */
export function writeGuid(emu: Emulator, address: number, first: number, tail: number[]): void {
  [first, ...tail].forEach((value, i) => emu.memory.writeU32(address + i * 4, value));
}

export function writeText(emu: Emulator, address: number, text: string, wide: boolean): void {
  if (wide) emu.memory.writeUTF16String(address, text); else emu.memory.writeCString(address, text);
}

const deviceType = (kind: Device['kind']): number => kind === 'mouse'
  ? c.DIDEVTYPE_MOUSE | (c.DIDEVTYPEMOUSE_TRADITIONAL << 8) : c.DIDEVTYPE_KEYBOARD | (c.DIDEVTYPEKEYBOARD_PCENH << 8);

/** Fill DIDEVICEINSTANCE; the caller has set its size */
export function writeDeviceInstance(emu: Emulator, address: number, kind: Device['kind'], wide: boolean): void {
  const guid = kind === 'mouse' ? c.GUID_SYSMOUSE : c.GUID_SYSKEYBOARD;
  writeGuid(emu, address + 4, guid, c.GUID_TAIL);
  writeGuid(emu, address + 4 + c.SIZEOF_GUID, guid, c.GUID_TAIL);
  const names = address + 8 + 2 * c.SIZEOF_GUID;
  emu.memory.writeU32(names - 4, deviceType(kind));
  const name = kind === 'mouse' ? 'Mouse' : 'Keyboard';
  writeText(emu, names, name, wide);
  writeText(emu, names + c.MAX_PATH * (wide ? 2 : 1), name, wide);
}

function writeObjectInstance(emu: Emulator, address: number, control: Control, offset: number, wide: boolean): void {
  if (isAxis(control)) writeGuid(emu, address + 4, c.GUID_AXES[control.instance], c.GUID_AXIS_TAIL);
  else if (control.name.startsWith('Button')) writeGuid(emu, address + 4, c.GUID_BUTTON, c.GUID_AXIS_TAIL);
  else writeGuid(emu, address + 4, c.GUID_KEY, c.GUID_KEY_TAIL);
  emu.memory.writeU32(address + 20, offset);
  emu.memory.writeU32(address + 24, objectId(control));
  emu.memory.writeU32(address + 28, 0);
  writeText(emu, address + 32, control.name, wide);
}

export function deviceMethods(emu: Emulator) {
  const { memory, rawInput } = emu;
  let sequence = 0;

  const isDown = (device: Device, control: Control): boolean => device.kind === 'keyboard'
    ? rawInput.isKeyDown(control.instance) : rawInput.isButtonDown(control.instance - MOUSE_AXES);

  const record = (device: Device, event: RawInputEvent): void => {
    if (event.device !== device.kind) return;
    let instance: number, data: number;
    if ('axis' in event) {
      instance = event.axis;
      const later = device.axesAfterEdge[instance];
      if (!device.relative) device.axes[instance] += event.delta;
      else if (event.beyond) {
        device.axes[instance] += (later ?? 0) + event.delta;
        device.axesAfterEdge[instance] = 0;
      } else if (later !== null) device.axesAfterEdge[instance] = later + event.delta;
      else device.axes[instance] += event.delta;
      data = device.relative ? event.delta : device.axes[instance];
    } else {
      instance = event.device === 'keyboard' ? event.scanCode : MOUSE_AXES + event.button;
      data = event.down ? 0x80 : 0;
    }
    const slot = device.slots.find(s => s.control.instance === instance);
    if (!slot) return;
    if (device.bufferSize) {
      if (device.buffer.length < device.bufferSize) {
        device.buffer.push({ offset: slot.offset, data, time: Date.now() >>> 0, sequence: ++sequence });
      } else device.overflowed = true;
    }
    if (device.event) emu._signalEvent?.(device.event);
  };

  const release = (device: Device): boolean => {
    if (!device.acquired) return false;
    device.acquired = false;
    if (device.listener) rawInput.listeners.delete(device.listener);
    device.listener = null;
    return true;
  };

  /** The control a DIOBJECTDATAFORMAT asks for, among those no other entry has taken */
  const findControl = (device: Device, guid: number, type: number, taken: Set<Control>): Control | undefined => {
    const anyInstance = (type & c.DIDFT_ANYINSTANCE) === c.DIDFT_ANYINSTANCE;
    const instance = (type >>> 8) & 0xFFFF;
    return device.controls.find(control => {
      if (taken.has(control) || !(control.type & type & (c.DIDFT_AXIS | c.DIDFT_BUTTON))) return false;
      if (!anyInstance && control.instance !== instance) return false;
      if (!guid) return true;
      const first = memory.readU32(guid);
      if (isAxis(control)) return first === c.GUID_AXES[control.instance];
      return first === (device.kind === 'keyboard' ? c.GUID_KEY : c.GUID_BUTTON);
    });
  };

  const findObject = (device: Device, object: number, how: number): Slot | undefined => device.slots.find(slot =>
    how === c.DIPH_BYOFFSET ? slot.offset === object : how === c.DIPH_BYID && objectId(slot.control) === object);

  return (get: () => Device): ComMethods => {
    const methods: ComMethods = {};
    // Force feedback, control panels and output: neither device has them
    for (let i = 0; i < DEVICE_ARGS.length; i++) methods[i] = () => c.DIERR_UNSUPPORTED;
    return {
      ...methods,
      0: () => { // QueryInterface(this, iid, out)
        const iid = memory.readU32(emu.readArg(1)), known = c.IID_DEVICES.includes(iid);
        if (known) {
          get().references++;
          if (iid) get().wide = c.IID_WIDE.includes(iid);
        }
        memory.writeU32(emu.readArg(2), known ? emu.readArg(0) : 0);
        return known ? c.DI_OK : c.E_NOINTERFACE;
      },
      1: () => ++get().references,
      2: () => {
        const device = get();
        device.references = Math.max(0, device.references - 1);
        if (!device.references) release(device);
        return device.references;
      },
      3: () => { // GetCapabilities(this, caps)
        const device = get(), caps = emu.readArg(1);
        if (!caps || memory.readU32(caps) < c.SIZEOF_DIDEVCAPS_DX3) return c.DIERR_INVALIDPARAM;
        const axes = device.controls.filter(isAxis).length;
        [c.DIDC_ATTACHED | c.DIDC_EMULATED, deviceType(device.kind), axes, device.controls.length - axes, 0]
          .forEach((value, i) => memory.writeU32(caps + 4 + i * 4, value));
        memory.fill(caps + c.SIZEOF_DIDEVCAPS_DX3, memory.readU32(caps) - c.SIZEOF_DIDEVCAPS_DX3, 0);
        return c.DI_OK;
      },
      4: () => { // EnumObjects(this, callback, context, flags)
        const device = get(), callback = emu.readArg(1), context = emu.readArg(2), flags = emu.readArg(3) & 0xFF;
        if (!callback) return c.DIERR_INVALIDPARAM;
        const size = 32 + c.MAX_PATH * (device.wide ? 2 : 1);
        const instance = emu.allocHeap(size);
        for (const control of device.controls) {
          if (flags && !(control.type & flags)) continue;
          memory.writeU32(instance, size);
          const offset = isAxis(control) ? control.instance * 4
            : device.kind === 'mouse' ? MOUSE_AXES * 4 + control.instance - MOUSE_AXES : control.instance;
          writeObjectInstance(emu, instance, control, offset, device.wide);
          if (emu.callCallback(callback, [instance, context]) === c.DIENUM_STOP) break;
        }
        return c.DI_OK;
      },
      5: () => { // GetProperty(this, property, header)
        const device = get(), property = emu.readArg(1), header = emu.readArg(2);
        if (!header) return c.DIERR_INVALIDPARAM;
        const data = header + 16;
        switch (property) {
          case c.DIPROP_BUFFERSIZE: memory.writeU32(data, device.bufferSize); return c.DI_OK;
          case c.DIPROP_AXISMODE: memory.writeU32(data, device.relative ? 1 : 0); return c.DI_OK;
          case c.DIPROP_GRANULARITY: memory.writeU32(data, 1); return c.DI_OK;
          case c.DIPROP_RANGE:
            memory.writeU32(data, c.DIPROPRANGE_NOMIN); memory.writeU32(data + 4, c.DIPROPRANGE_NOMAX);
            return c.DI_OK;
          default: return c.DIERR_UNSUPPORTED;
        }
      },
      6: () => { // SetProperty(this, property, header)
        const device = get(), property = emu.readArg(1), header = emu.readArg(2);
        if (!header) return c.DIERR_INVALIDPARAM;
        const value = memory.readU32(header + 16);
        if (property !== c.DIPROP_BUFFERSIZE && property !== c.DIPROP_AXISMODE) return c.DIERR_UNSUPPORTED;
        if (device.acquired) return c.DIERR_ACQUIRED;
        if (property === c.DIPROP_BUFFERSIZE) device.bufferSize = value; else device.relative = value !== 0;
        return c.DI_OK;
      },
      7: () => { // Acquire(this)
        const device = get();
        if (!device.slots.length) return c.DIERR_INVALIDPARAM;
        if (device.acquired) return c.S_FALSE;
        device.acquired = true;
        device.axes.fill(0);
        device.axesAfterEdge.fill(null);
        device.buffer.length = 0;
        device.overflowed = false;
        device.listener = event => record(device, event);
        rawInput.listeners.add(device.listener);
        return c.DI_OK;
      },
      8: () => release(get()) ? c.DI_OK : c.DI_NOEFFECT, // Unacquire(this)
      9: () => { // GetDeviceState(this, size, state)
        const device = get(), size = emu.readArg(1), state = emu.readArg(2);
        if (!state || size !== device.stateSize) return c.DIERR_INVALIDPARAM;
        if (!device.acquired) return c.DIERR_NOTACQUIRED;
        memory.fill(state, size, 0);
        for (const { control, offset } of device.slots) {
          if (isAxis(control)) memory.writeU32(state + offset, device.axes[control.instance]);
          else if (isDown(device, control)) memory.writeU8(state + offset, 0x80);
        }
        if (device.relative) {
          device.axes = device.axesAfterEdge.map(later => later ?? 0);
          device.axesAfterEdge.fill(null);
        }
        return c.DI_OK;
      },
      10: () => { // GetDeviceData(this, objectSize, data, inOut, flags)
        const device = get(), [, size, data, inOut, flags] = [0, 1, 2, 3, 4].map(i => emu.readArg(i));
        if (!inOut || size < c.SIZEOF_DIDEVICEOBJECTDATA_DX3) return c.DIERR_INVALIDPARAM;
        if (!device.acquired) return c.DIERR_NOTACQUIRED;
        const count = Math.min(memory.readU32(inOut), device.buffer.length);
        if (data) {
          for (let i = 0; i < count; i++) {
            const change = device.buffer[i], address = data + i * size;
            memory.fill(address, size, 0);
            [change.offset, change.data, change.time, change.sequence].forEach((value, j) => memory.writeU32(address + j * 4, value));
          }
        }
        memory.writeU32(inOut, count);
        const { overflowed } = device;
        if (!(flags & c.DIGDD_PEEK)) {
          device.buffer.splice(0, count);
          device.overflowed = false;
        }
        return overflowed ? c.S_FALSE : c.DI_OK; // DI_BUFFEROVERFLOW
      },
      11: () => { // SetDataFormat(this, format)
        const device = get(), format = emu.readArg(1);
        if (!format) return c.DIERR_INVALIDPARAM;
        if (device.acquired) return c.DIERR_ACQUIRED;
        const [, objectSize, flags, stateSize, count, objects] = [0, 1, 2, 3, 4, 5].map(i => memory.readU32(format + i * 4));
        const slots: Slot[] = [], taken = new Set<Control>();
        for (let i = 0; i < count; i++) {
          const [guid, offset, type] = [0, 4, 8].map(field => memory.readU32(objects + i * objectSize + field));
          const control = findControl(device, guid, type, taken);
          if (control) {
            taken.add(control);
            slots.push({ control, offset });
          } else if (!(type & c.DIDFT_OPTIONAL)) return c.DIERR_INVALIDPARAM;
        }
        Object.assign(device, { slots, stateSize, relative: (flags & c.DIDF_RELAXIS) !== 0 });
        return c.DI_OK;
      },
      12: () => { // SetEventNotification(this, event)
        if (get().acquired) return c.DIERR_ACQUIRED;
        get().event = emu.readArg(1);
        return c.DI_OK;
      },
      13: () => c.DI_OK, // SetCooperativeLevel(this, window, flags)
      14: () => { // GetObjectInfo(this, instance, object, how)
        const device = get(), slot = findObject(device, emu.readArg(2), emu.readArg(3));
        if (!slot) return c.DIERR_OBJECTNOTFOUND;
        writeObjectInstance(emu, emu.readArg(1), slot.control, slot.offset, device.wide);
        return c.DI_OK;
      },
      15: () => { // GetDeviceInfo(this, instance)
        if (!emu.readArg(1)) return c.DIERR_INVALIDPARAM;
        writeDeviceInstance(emu, emu.readArg(1), get().kind, get().wide);
        return c.DI_OK;
      },
      16: () => c.DI_OK, // RunControlPanel(this, owner, flags)
      17: () => c.DI_OK, // Initialize(this, instance, version, guid)
      19: () => c.DI_OK, // EnumEffects: there are none
      23: () => c.DI_OK, // EnumCreatedEffectObjects
      25: () => c.DI_NOEFFECT, // Poll: these devices report by themselves
    };
  };
}
