import type { Emulator } from '../../emulator';
import { parseGuid } from '../ole/com-helpers';
import { copyBstr, freeBstr } from './bstr';
import {
  DISP_E_ARRAYISLOCKED, DISP_E_BADINDEX, E_INVALIDARG, E_OUTOFMEMORY, E_UNEXPECTED, IID, S_OK, SIZEOF_VARIANT, VARIANT_DATA, VT,
} from './constants';

// SAFEARRAY; the bounds of the last dimension come first
const SA_DIMS = 0, SA_FEATURES = 2, SA_ELEMENT = 4, SA_LOCKS = 8, SA_DATA = 12, SA_BOUNDS = 16, SIZEOF_BOUND = 8;
const FADF_BSTR = 0x100, FADF_UNKNOWN = 0x200, FADF_DISPATCH = 0x400, FADF_VARIANT = 0x800;
const FEATURES: Record<number, number> = {
  [VT.BSTR]: FADF_BSTR, [VT.UNKNOWN]: FADF_UNKNOWN, [VT.DISPATCH]: FADF_DISPATCH, [VT.VARIANT]: FADF_VARIANT,
};
const SIZES: Record<number, number> = {
  [VT.I1]: 1, [VT.UI1]: 1, [VT.I2]: 2, [VT.UI2]: 2, [VT.BOOL]: 2, [VT.R8]: 8, [VT.CY]: 8, [VT.DATE]: 8, [VT.DECIMAL]: 16, [VT.VARIANT]: SIZEOF_VARIANT,
};
const MAX_DIMS = 60;
/** Room in front of the descriptor for what its features tell of: the type, or the interface of the elements */
const SA_HIDDEN = 16, SA_TYPE = -4, SA_INTERFACE = -16, SIZEOF_GUID = 16;
const FADF_RECORD = 0x20, FADF_HAVEIID = 0x40, FADF_HAVEVARTYPE = 0x80;
/** On the stack, in static memory, or of a size that cannot change */
const FADF_NOT_ALLOCATED = 0x01 | 0x02 | 0x10;

function describe(emu: Emulator, array: number) {
  const { memory } = emu, dims = memory.readU16(array + SA_DIMS);
  const bounds = Array.from({ length: dims }, (_, i) => ({
    count: memory.readU32(array + SA_BOUNDS + i * SIZEOF_BOUND), low: memory.readI32(array + SA_BOUNDS + i * SIZEOF_BOUND + 4),
  }));
  return {
    dims, bounds, features: memory.readU16(array + SA_FEATURES), element: memory.readU32(array + SA_ELEMENT),
    data: memory.readU32(array + SA_DATA), length: bounds.reduce((all, { count }) => all * count, dims ? 1 : 0),
  };
}

function newDescriptor(emu: Emulator, dims: number): number {
  const block = emu.allocHeap(SA_HIDDEN + SA_BOUNDS + dims * SIZEOF_BOUND);
  if (!block) return 0;
  emu.memory.writeU16(block + SA_HIDDEN + SA_DIMS, dims);
  return block + SA_HIDDEN;
}

const freeDescriptor = (emu: Emulator, array: number): void => { emu.heapAllocSizes.delete(array - SA_HIDDEN); };

/** Note the type of the elements where the array says that it can be found */
function noteType(emu: Emulator, array: number, type: number): void {
  const { memory } = emu, objects = FEATURES[type] & (FADF_UNKNOWN | FADF_DISPATCH);
  memory.writeU16(array + SA_FEATURES, (FEATURES[type] ?? 0) | (objects ? FADF_HAVEIID : FADF_HAVEVARTYPE));
  memory.writeU32(array + SA_ELEMENT, SIZES[type] ?? 4);
  if (objects) memory.copyFrom(array + SA_INTERFACE, parseGuid(`{${type === VT.UNKNOWN ? IID.UNKNOWN : IID.DISPATCH}}`)!);
  else memory.writeU32(array + SA_TYPE, type);
}

function allocData(emu: Emulator, array: number): number {
  const { element, length } = describe(emu, array), data = emu.allocHeap(element * length);
  emu.memory.writeU32(array + SA_DATA, data);
  return data;
}

/** Each string inside the array, also those in variants, as the place that points to it */
function eachString(emu: Emulator, { features, data, length }: ReturnType<typeof describe>, visit: (place: number) => void): void {
  for (let i = 0; i < length; i++) {
    if (features & FADF_BSTR) visit(data + i * 4);
    else if (features & FADF_VARIANT && emu.memory.readU16(data + i * SIZEOF_VARIANT) === VT.BSTR) visit(data + i * SIZEOF_VARIANT + VARIANT_DATA);
    else if (!(features & FADF_VARIANT)) return;
  }
}

function destroyData(emu: Emulator, array: number): void {
  const about = describe(emu, array);
  eachString(emu, about, place => freeBstr(emu, emu.memory.readU32(place)));
  emu.heapAllocSizes.delete(about.data);
  emu.memory.writeU32(array + SA_DATA, 0);
}

export function destroyArray(emu: Emulator, array: number): number {
  if (!array) return S_OK;
  if (emu.memory.readU32(array + SA_LOCKS)) return DISP_E_ARRAYISLOCKED;
  destroyData(emu, array);
  freeDescriptor(emu, array);
  return S_OK;
}

export function copyArray(emu: Emulator, array: number): number {
  if (!array) return 0;
  const { memory } = emu, { dims, element, length, data } = describe(emu, array), copy = newDescriptor(emu, dims);
  const hidden = memory.readU16(array + SA_FEATURES) & (FADF_RECORD | FADF_HAVEIID | FADF_HAVEVARTYPE) ? SA_HIDDEN : 0;
  memory.copyFrom(copy - hidden, memory.slice(array - hidden, hidden + SA_BOUNDS + dims * SIZEOF_BOUND).slice());
  memory.writeU16(copy + SA_FEATURES, memory.readU16(copy + SA_FEATURES) & ~FADF_NOT_ALLOCATED);
  memory.writeU32(copy + SA_LOCKS, 0);
  memory.copyFrom(allocData(emu, copy), memory.slice(data, element * length).slice());
  eachString(emu, describe(emu, copy), place => memory.writeU32(place, copyBstr(emu, memory.readU32(place))));
  return copy;
}

export function registerSafeArray(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu;

  const create = (type: number, bounds: { count: number; low: number }[]): number => {
    if (!bounds.length || bounds.length > MAX_DIMS) return 0;
    const array = newDescriptor(emu, bounds.length);
    noteType(emu, array, type);
    [...bounds].reverse().forEach(({ count, low }, i) => {
      memory.writeU32(array + SA_BOUNDS + i * SIZEOF_BOUND, count);
      memory.writeU32(array + SA_BOUNDS + i * SIZEOF_BOUND + 4, low >>> 0);
    });
    allocData(emu, array);
    return array;
  };
  const createFrom = () => // (type, dimensions, bounds)
    create(emu.readArg(0), Array.from({ length: Math.min(emu.readArg(1), MAX_DIMS + 1) }, (_, i) => ({
      count: memory.readU32(emu.readArg(2) + i * SIZEOF_BOUND), low: memory.readI32(emu.readArg(2) + i * SIZEOF_BOUND + 4),
    })));
  const createVector = () => create(emu.readArg(0), [{ low: emu.readArg(1) | 0, count: emu.readArg(2) }]);
  oleaut32.register('SafeArrayCreate', 3, createFrom);
  oleaut32.register('SafeArrayCreateEx', 4, createFrom);
  oleaut32.register('SafeArrayCreateVector', 3, createVector);
  oleaut32.register('SafeArrayCreateVectorEx', 4, createVector);
  oleaut32.register('SafeArrayAllocDescriptor', 2, () => {
    const dims = emu.readArg(0);
    if (!dims || dims > MAX_DIMS) return E_INVALIDARG;
    memory.writeU32(emu.readArg(1), newDescriptor(emu, dims));
    return S_OK;
  });
  oleaut32.register('SafeArrayAllocDescriptorEx', 3, () => { // (type, dimensions, result)
    const [type, dims, result] = [0, 1, 2].map(i => emu.readArg(i));
    if (!dims || dims > MAX_DIMS) return E_INVALIDARG;
    const array = newDescriptor(emu, dims);
    noteType(emu, array, type);
    memory.writeU32(result, array);
    return S_OK;
  });
  const features = (array: number) => memory.readU16(array + SA_FEATURES);
  oleaut32.register('SafeArrayGetVartype', 2, () => {
    const array = emu.readArg(0), has = features(array);
    const known = Object.keys(FEATURES).map(Number).find(type => has & FEATURES[type]);
    const type = has & FADF_HAVEVARTYPE ? memory.readU32(array + SA_TYPE) : known;
    if (type === undefined) return E_INVALIDARG;
    memory.writeU16(emu.readArg(1), type);
    return S_OK;
  });
  oleaut32.register('SafeArrayGetIID', 2, () => {
    if (!(features(emu.readArg(0)) & FADF_HAVEIID)) return E_INVALIDARG;
    memory.copyFrom(emu.readArg(1), memory.slice(emu.readArg(0) + SA_INTERFACE, SIZEOF_GUID).slice());
    return S_OK;
  });
  oleaut32.register('SafeArraySetIID', 2, () => {
    if (!(features(emu.readArg(0)) & FADF_HAVEIID)) return E_INVALIDARG;
    memory.copyFrom(emu.readArg(0) + SA_INTERFACE, memory.slice(emu.readArg(1), SIZEOF_GUID).slice());
    return S_OK;
  });
  // Arrays of records need a type library that describes these
  for (const name of ['SafeArrayGetRecordInfo', 'SafeArraySetRecordInfo']) oleaut32.register(name, 2, () => E_INVALIDARG);
  oleaut32.register('SafeArrayCopyData', 2, () => { // (from, to): arrays of the same shape
    const from = describe(emu, emu.readArg(0)), to = describe(emu, emu.readArg(1));
    if (from.length !== to.length || from.element !== to.element) return E_INVALIDARG;
    eachString(emu, to, place => freeBstr(emu, memory.readU32(place)));
    memory.copyFrom(to.data, memory.slice(from.data, from.length * from.element).slice());
    eachString(emu, to, place => memory.writeU32(place, copyBstr(emu, memory.readU32(place))));
    return S_OK;
  });
  oleaut32.register('SafeArrayAllocData', 1, () => (allocData(emu, emu.readArg(0)) ? S_OK : E_OUTOFMEMORY));
  oleaut32.register('SafeArrayDestroy', 1, () => destroyArray(emu, emu.readArg(0)));
  oleaut32.register('SafeArrayDestroyDescriptor', 1, () => { freeDescriptor(emu, emu.readArg(0)); return S_OK; });
  oleaut32.register('SafeArrayDestroyData', 1, () => {
    if (memory.readU32(emu.readArg(0) + SA_LOCKS)) return DISP_E_ARRAYISLOCKED;
    destroyData(emu, emu.readArg(0));
    return S_OK;
  });
  oleaut32.register('SafeArrayCopy', 2, () => { memory.writeU32(emu.readArg(1), copyArray(emu, emu.readArg(0))); return S_OK; });
  oleaut32.register('SafeArrayRedim', 2, () => { // (array, new bounds of the last dimension)
    const array = emu.readArg(0), before = describe(emu, array);
    if (memory.readU32(array + SA_LOCKS)) return DISP_E_ARRAYISLOCKED;
    memory.copyFrom(array + SA_BOUNDS, memory.slice(emu.readArg(1), SIZEOF_BOUND).slice());
    const { length } = describe(emu, array), data = allocData(emu, array);
    memory.copyFrom(data, memory.slice(before.data, Math.min(length, before.length) * before.element).slice());
    return S_OK;
  });

  oleaut32.register('SafeArrayGetDim', 1, () => (emu.readArg(0) ? memory.readU16(emu.readArg(0) + SA_DIMS) : 0));
  oleaut32.register('SafeArrayGetElemsize', 1, () => (emu.readArg(0) ? memory.readU32(emu.readArg(0) + SA_ELEMENT) : 0));
  const bound = (upper: boolean) => () => { // (array, dimension from 1, result)
    const { dims, bounds } = describe(emu, emu.readArg(0)), about = bounds[dims - emu.readArg(1)];
    if (!about) return DISP_E_BADINDEX;
    memory.writeU32(emu.readArg(2), (upper ? about.low + about.count - 1 : about.low) >>> 0);
    return S_OK;
  };
  oleaut32.register('SafeArrayGetLBound', 3, bound(false));
  oleaut32.register('SafeArrayGetUBound', 3, bound(true));

  const lock = (by: number) => (): number => {
    const at = emu.readArg(0) + SA_LOCKS, locks = memory.readU32(at) + by;
    if (locks < 0) return E_UNEXPECTED;
    memory.writeU32(at, locks);
    return S_OK;
  };
  oleaut32.register('SafeArrayLock', 1, lock(1));
  oleaut32.register('SafeArrayUnlock', 1, lock(-1));
  oleaut32.register('SafeArrayUnaccessData', 1, lock(-1));
  oleaut32.register('SafeArrayAccessData', 2, () => {
    memory.writeU32(emu.readArg(1), memory.readU32(emu.readArg(0) + SA_DATA));
    return lock(1)();
  });

  /** Address of an element by its indices, those of the first dimension first */
  const elementAt = (array: number, indices: number): number => {
    const { dims, bounds, element, data } = describe(emu, array);
    let offset = 0, stride = 1;
    for (let i = 0; i < dims; i++) {
      const index = memory.readI32(indices + (dims - 1 - i) * 4) - bounds[i].low;
      if (index < 0 || index >= bounds[i].count) return 0;
      offset += index * stride;
      stride *= bounds[i].count;
    }
    return data + offset * element;
  };
  oleaut32.register('SafeArrayPtrOfIndex', 3, () => {
    const at = elementAt(emu.readArg(0), emu.readArg(1));
    if (at) memory.writeU32(emu.readArg(2), at);
    return at ? S_OK : DISP_E_BADINDEX;
  });

  const ADD_REF = 1;
  const addReference = (object: number) =>
    (object ? emu.tailCall(memory.readU32(memory.readU32(object) + ADD_REF * 4), [object], () => S_OK) : S_OK);
  oleaut32.register('SafeArrayGetElement', 3, () => { // (array, indices, result)
    const at = elementAt(emu.readArg(0), emu.readArg(1)), result = emu.readArg(2), { features, element } = describe(emu, emu.readArg(0));
    if (!at) return DISP_E_BADINDEX;
    memory.copyFrom(result, memory.slice(at, element).slice());
    if (features & FADF_BSTR) memory.writeU32(result, copyBstr(emu, memory.readU32(at)));
    if (features & FADF_VARIANT && memory.readU16(at) === VT.BSTR) memory.writeU32(result + VARIANT_DATA, copyBstr(emu, memory.readU32(at + VARIANT_DATA)));
    return features & (FADF_UNKNOWN | FADF_DISPATCH) ? addReference(memory.readU32(at)) : S_OK;
  });
  oleaut32.register('SafeArrayPutElement', 3, () => { // (array, indices, value); strings and objects are passed themselves
    const at = elementAt(emu.readArg(0), emu.readArg(1)), value = emu.readArg(2), { features, element } = describe(emu, emu.readArg(0));
    if (!at) return DISP_E_BADINDEX;
    if (features & FADF_BSTR) {
      freeBstr(emu, memory.readU32(at));
      memory.writeU32(at, copyBstr(emu, value));
    } else if (features & (FADF_UNKNOWN | FADF_DISPATCH)) {
      memory.writeU32(at, value);
      return addReference(value);
    } else {
      memory.copyFrom(at, memory.slice(value, element).slice());
      if (features & FADF_VARIANT && memory.readU16(at) === VT.BSTR) memory.writeU32(at + VARIANT_DATA, copyBstr(emu, memory.readU32(value + VARIANT_DATA)));
    }
    return S_OK;
  });
}
