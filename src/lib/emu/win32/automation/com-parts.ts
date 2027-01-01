import type { Emulator } from '../../emulator';
import { ComClass } from '../com-class';
import type { ComMethods } from '../com-object';
import { readGuid } from '../ole/com-helpers';
import { CONNECT_E_NOCONNECTION, DISP_E_MEMBERNOTFOUND, DISP_E_UNKNOWNNAME, E_NOINTERFACE, E_NOTIMPL, E_POINTER, IID, S_OK, SIZEOF_VARIANT, VARIANT_DATA, VT } from './constants';
import { readScalar, writeConverted } from './convert';
import { variantData } from './variant';

const POINTER_SIZE = 4;
const ADD_REF = 1, RELEASE = 2, READ = 3, WRITE = 4, ON_CHANGED = 3;
const DISPATCH_METHOD = 1, DISPATCH_PROPERTYGET = 2, DISPID_UNKNOWN = 0xFFFFFFFF;
const E_FAIL = 0x80004005;

/** State that all interfaces of one object share */
export interface Shared { references: number; addresses: number[]; sinks: Map<number, number> }
export const newShared = (): Shared => ({ references: 1, addresses: [], sinks: new Map() });

/** One interface of a class. `args` has the stack arguments of each method, the three of IUnknown included */
export interface Part<T> { iids: string[]; args: number[]; methods: (get: () => T) => ComMethods }

/** Call a method of an object, as the last step of a handler */
export const callMethod = (emu: Emulator, object: number, method: number, args: number[], then: (result: number) => number | undefined): number | undefined =>
  emu.tailCall(emu.memory.readU32(emu.memory.readU32(object) + method * POINTER_SIZE), [object, ...args], then);

/** A class whose objects have several interfaces; the first one is also their IUnknown */
export class ComParts<T extends Shared> {
  private readonly classes: ComClass<T>[];

  constructor(private readonly emu: Emulator, name: string, private readonly parts: Part<T>[], private readonly released: (object: T) => void) {
    this.classes = parts.map((part, i) => new ComClass<T>(emu, `${name}${i}`, part.args, get => ({ ...this.unknown(get), ...part.methods(get) })));
  }

  /** The address of an interface of an object; 0 when it has no such one */
  address(object: T, iid: string): number {
    const index = iid === IID.UNKNOWN ? 0 : this.parts.findIndex(part => part.iids.includes(iid));
    return index < 0 ? 0 : object.addresses[index] ||= this.classes[index].create(object);
  }

  /** Give a new object to the program that asks for one of its interfaces */
  hand(object: T, iid: number, result: number): number {
    const address = this.address(object, iid ? readGuid(this.emu, iid) : IID.UNKNOWN);
    this.emu.memory.writeU32(result, address);
    return address ? S_OK : E_NOINTERFACE;
  }

  find(address: number): T | undefined {
    for (const part of this.classes) if (part.get(address)) return part.get(address);
    return undefined;
  }

  private unknown(get: () => T): ComMethods {
    const { emu } = this;
    return {
      0: () => {
        if (!emu.readArg(2)) return E_POINTER;
        const result = this.hand(get(), emu.readArg(1), emu.readArg(2));
        if (result === S_OK) get().references++;
        return result;
      },
      1: () => ++get().references,
      2: () => {
        const object = get();
        if (!object) return 0;
        if (--object.references > 0) return object.references;
        object.addresses.forEach((address, i) => { if (address) this.classes[i].delete(address); });
        this.released(object);
        return releaseAll(emu, [...object.sinks.values()]);
      },
    };
  }
}

const releaseAll = (emu: Emulator, [object, ...others]: number[]): number | undefined =>
  (object ? callMethod(emu, object, RELEASE, [], () => releaseAll(emu, others)) : 0);

/** Tell those who listen that a property has changed */
export function notifyChange(emu: Emulator, object: Shared, property: number, sinks = [...object.sinks.values()]): number | undefined {
  const [sink, ...others] = sinks;
  return sink ? callMethod(emu, sink, ON_CHANGED, [property], () => notifyChange(emu, object, property, others)) : S_OK;
}

/** IConnectionPointContainer and its only point, for IPropertyNotifySink */
export function connectionParts<T extends Shared>(emu: Emulator, owner: () => ComParts<T>): Part<T>[] {
  const { memory } = emu;
  let cookies = 0;
  const give = (object: T, iid: string, result: number) => {
    object.references++;
    memory.writeU32(result, owner().address(object, iid));
    return S_OK;
  };
  return [{
    iids: [IID.CONNECTION_POINT_CONTAINER], args: [3, 1, 1, 2, 3],
    methods: get => ({
      3: () => { memory.writeU32(emu.readArg(1), 0); return E_NOTIMPL; }, // EnumConnectionPoints
      4: () => { // FindConnectionPoint(iid, point)
        if (readGuid(emu, emu.readArg(1)) === IID.PROPERTY_NOTIFY_SINK) return give(get(), IID.CONNECTION_POINT, emu.readArg(2));
        memory.writeU32(emu.readArg(2), 0);
        return CONNECT_E_NOCONNECTION;
      },
    }),
  }, {
    iids: [IID.CONNECTION_POINT], args: [3, 1, 1, 2, 2, 3, 2, 2],
    methods: get => ({
      3: () => E_NOTIMPL, // GetConnectionInterface
      4: () => give(get(), IID.CONNECTION_POINT_CONTAINER, emu.readArg(1)),
      5: () => { // Advise(sink, cookie)
        const object = get(), sink = emu.readArg(1), result = emu.readArg(2);
        return callMethod(emu, sink, ADD_REF, [], () => {
          object.sinks.set(++cookies, sink);
          memory.writeU32(result, cookies);
          return S_OK;
        });
      },
      6: () => { // Unadvise(cookie)
        const { sinks } = get(), cookie = emu.readArg(1), sink = sinks.get(cookie);
        if (!sink) return CONNECT_E_NOCONNECTION;
        sinks.delete(cookie);
        return callMethod(emu, sink, RELEASE, [], () => S_OK);
      },
      7: () => { memory.writeU32(emu.readArg(1), 0); return E_NOTIMPL; }, // EnumConnections
    }),
  }];
}

export interface Property<T> { name: string; id: number; type: number; get: (object: T) => number | string; put?: (object: T, value: number | string) => number | undefined }

/** IDispatch for an object that has only properties */
export function dispatchPart<T extends Shared>(emu: Emulator, iid: string, properties: Property<T>[]): Part<T> {
  const { memory } = emu;
  return {
    iids: [IID.DISPATCH, iid], args: [3, 1, 1, 2, 4, 6, 9],
    methods: get => ({
      3: () => { memory.writeU32(emu.readArg(1), 0); return S_OK; },
      4: () => { if (emu.readArg(3)) memory.writeU32(emu.readArg(3), 0); return E_NOTIMPL; },
      5: () => { // GetIDsOfNames(iid, names, count, locale, ids)
        const name = memory.readUTF16String(memory.readU32(emu.readArg(2))).toLowerCase(), property = properties.find(p => p.name === name);
        for (let i = 0; i < emu.readArg(3); i++) memory.writeU32(emu.readArg(5) + i * 4, i === 0 && property ? property.id : DISPID_UNKNOWN);
        return property && emu.readArg(3) === 1 ? S_OK : DISP_E_UNKNOWNNAME;
      },
      6: () => { // Invoke(id, iid, locale, flags, arguments, result, exception, badArgument)
        const property = properties.find(p => p.id === (emu.readArg(1) | 0)), locale = emu.readArg(3), flags = emu.readArg(4) & 0xFFFF, result = emu.readArg(6);
        if (!property) return DISP_E_MEMBERNOTFOUND;
        if (flags & (DISPATCH_METHOD | DISPATCH_PROPERTYGET)) {
          if (!result) return S_OK;
          memory.fill(result, SIZEOF_VARIANT, 0);
          memory.writeU16(result, property.type);
          const value = property.get(get());
          return writeConverted(emu, typeof value === 'string' ? VT.BSTR : VT.R8, value, property.type, result + VARIANT_DATA, locale);
        }
        const given = memory.readU32(emu.readArg(5)), { type, at } = variantData(emu, given), value = readScalar(emu, type, at);
        return property.put && value !== null ? property.put(get(), value) : DISP_E_MEMBERNOTFOUND;
      },
    }),
  };
}

/** Read from an IStream, as the last step of a handler; `then` gets fewer bytes when there are no more */
export function readStream(emu: Emulator, stream: number, count: number, then: (bytes: Uint8Array) => number | undefined): number | undefined {
  const buffer = emu.allocHeap(count + POINTER_SIZE), done = buffer;
  emu.memory.writeU32(done, 0);
  return callMethod(emu, stream, READ, [buffer + POINTER_SIZE, count, done], () => {
    const bytes = emu.memory.slice(buffer + POINTER_SIZE, Math.min(count, emu.memory.readU32(done))).slice();
    emu.heapAllocSizes.delete(buffer);
    return then(bytes);
  });
}

export function writeStream(emu: Emulator, stream: number, bytes: Uint8Array, then = (result: number): number | undefined => result): number | undefined {
  const buffer = emu.allocHeap(bytes.length + POINTER_SIZE);
  emu.memory.copyFrom(buffer + POINTER_SIZE, bytes);
  return callMethod(emu, stream, WRITE, [buffer + POINTER_SIZE, bytes.length, buffer], result => {
    emu.heapAllocSizes.delete(buffer);
    return then(result);
  });
}

/** IPersistStream */
export function persistPart<T extends Shared>(
  emu: Emulator, clsid: Uint8Array, load: (object: T, stream: number) => number | undefined, save: (object: T) => Uint8Array | null,
): Part<T> {
  const { memory } = emu;
  return {
    iids: [IID.PERSIST, IID.PERSIST_STREAM], args: [3, 1, 1, 2, 1, 2, 3, 2],
    methods: get => ({
      3: () => { memory.copyFrom(emu.readArg(1), clsid); return S_OK; },
      4: () => S_OK, // IsDirty: yes
      5: () => load(get(), emu.readArg(1)),
      6: () => { const bytes = save(get()); return bytes ? writeStream(emu, emu.readArg(1), bytes) : E_FAIL; },
      7: () => {
        memory.writeU32(emu.readArg(1), save(get())?.length ?? 0);
        memory.writeU32(emu.readArg(1) + 4, 0);
        return S_OK;
      },
    }),
  };
}
