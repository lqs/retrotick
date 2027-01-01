import type { Emulator } from '../../emulator';
import { ComClass } from '../com-class';
import { exportedFunction, loadLibrary } from '../kernel32/module';
import { HKEY_CLASSES_ROOT } from '../types';
import { parseGuid, readGuid, unknownMethods, type Counted } from './com-helpers';
import { CLASS_E_NOAGGREGATION, E_INVALIDARG, E_NOINTERFACE, IID_ICLASSFACTORY, IID_IUNKNOWN, REGDB_E_CLASSNOTREG, S_OK, SIZEOF_GUID } from './constants';
import { readRegistryText } from './registry-text';

/** Makes an object of a class that the emulator implements: (interface, result) */
export type Maker = (iid: number, result: number) => number;

const QUERY_INTERFACE = 0, ADD_REF = 1, RELEASE = 2, CREATE_INSTANCE = 3;
const CLSCTX_INPROC = 0x1 | 0x2 | 0x10; // server, handler, and their 16-bit form
const REGCLS_SINGLEUSE = 0, REGCLS_SUSPENDED = 4, REGCLS_KIND = 3;
const CO_E_DLLNOTFOUND = 0x800401F8, CO_E_ERRORINDLL = 0x800401F9, CO_S_NOTALLINTERFACES = 0x00080012;
const FAILED = (result: number): boolean => result >>> 31 === 1;
// MULTI_QI: interface, object, result
const SIZEOF_MULTI_QI = 12, MQI_OBJECT = 4, MQI_RESULT = 8;

interface Registration { clsid: string; object: number; suspended: boolean; single: boolean }
interface Factory extends Counted { make: Maker }
type Then = (result: number) => number | undefined;

/** Class objects: those programs register, those of libraries in the registry, and those of the emulator */
export function registerClassObjects(emu: Emulator, builtin: (clsid: string) => Maker | null): void {
  const ole32 = emu.registerDll('OLE32.DLL'), { memory } = emu, arg = (i: number) => emu.readArg(i);
  const registrations = new Map<number, Registration>();
  let lastCookie = 0;

  const call = (object: number, method: number, args: number[], then: Then): number | undefined =>
    emu.tailCall(memory.readU32(memory.readU32(object) + method * 4), [object, ...args], result => then(result >>> 0));
  const release = (object: number, result: number): number | undefined => call(object, RELEASE, [], () => result);
  /** Memory for the time of a call, which the program reads or writes */
  const scratch = (size: number) => {
    const at = emu.allocHeap(size);
    return { at, free: () => { emu.heapAllocSizes.delete(at); } };
  };
  const guidAt = (guid: string): { at: number; free: () => void } => {
    const place = scratch(SIZEOF_GUID);
    memory.copyFrom(place.at, parseGuid(guid)!);
    return place;
  };

  const factories = new ComClass<Factory>(emu, 'IClassFactory', [3, 1, 1, 4, 2], get => ({
    ...unknownMethods(emu, [IID_ICLASSFACTORY], get, (_, address) => factories.delete(address)),
    3: () => { // CreateInstance(outer, iid, result)
      if (!arg(1)) return get().make(arg(2), arg(3));
      memory.writeU32(arg(3), 0);
      return CLASS_E_NOAGGREGATION;
    },
    4: () => S_OK, // LockServer
  }));

  /** The class that stands in for another one, by TreatAs in the registry */
  const standIn = (clsid: string): string => {
    const other = readRegistryText(emu, HKEY_CLASSES_ROOT, `CLSID\\{${clsid}}\\TreatAs`);
    return other && parseGuid(other) ? other.replace(/[{}]/g, '').toLowerCase() : clsid;
  };

  /** Get the class object of a class; `then` runs with its result */
  const classObject = (wanted: string, context: number, iid: number, result: number, then: Then): number | undefined => {
    const clsid = standIn(wanted);
    memory.writeU32(result, 0);
    for (const [cookie, registered] of registrations) {
      if (registered.clsid !== clsid || registered.suspended) continue;
      if (registered.single) registrations.delete(cookie);
      return call(registered.object, QUERY_INTERFACE, [iid, result], answer => (registered.single ? call(registered.object, RELEASE, [], () => then(answer)) : then(answer)));
    }
    const make = builtin(clsid);
    if (make) {
      const known = [IID_IUNKNOWN, IID_ICLASSFACTORY].includes(readGuid(emu, iid));
      if (known) memory.writeU32(result, factories.create({ make, references: 1 }));
      return then(known ? S_OK : E_NOINTERFACE);
    }
    const library = context & CLSCTX_INPROC ? readRegistryText(emu, HKEY_CLASSES_ROOT, `CLSID\\{${clsid}}\\InprocServer32`) : null;
    if (!library) return then(REGDB_E_CLASSNOTREG);
    return loadLibrary(emu, library.replace(/^"(.*)"$/, '$1'), module => {
      if (!module) return then(CO_E_DLLNOTFOUND);
      const entry = exportedFunction(emu, module, 'DllGetClassObject');
      if (!entry) return then(CO_E_ERRORINDLL);
      const id = guidAt(clsid);
      return emu.tailCall(entry, [id.at, iid, result], answer => { id.free(); return then(answer >>> 0); });
    });
  };

  /** Make an object; `then` runs with the result */
  const create = (clsid: string, outer: number, context: number, iid: number, result: number, then: Then): number | undefined => {
    const factoryId = guidAt(IID_ICLASSFACTORY), place = scratch(4);
    memory.writeU32(result, 0);
    return classObject(clsid, context, factoryId.at, place.at, found => {
      const factory = memory.readU32(place.at);
      factoryId.free();
      place.free();
      if (FAILED(found) || !factory) return then(FAILED(found) ? found : E_NOINTERFACE);
      return call(factory, CREATE_INSTANCE, [outer, iid, result], answer => call(factory, RELEASE, [], () => then(answer)));
    });
  };

  ole32.register('CoGetClassObject', 5, () => // (class, context, server, interface, result)
    (arg(0) && arg(3) && arg(4) ? classObject(readGuid(emu, arg(0)), arg(1), arg(3), arg(4), result => result) : E_INVALIDARG));
  ole32.register('CoCreateInstance', 5, () => { // (class, outer, context, interface, result)
    const [clsid, outer, context, iid, result] = [0, 1, 2, 3, 4].map(arg);
    if (!clsid || !iid || !result) return E_INVALIDARG;
    return create(readGuid(emu, clsid), outer, context, iid, result, answer => answer);
  });
  ole32.register('CoCreateInstanceEx', 6, () => { // (class, outer, context, server, count, interfaces)
    const [clsid, outer, context, , count, wanted] = [0, 1, 2, 3, 4, 5].map(arg);
    if (!clsid || !count || !wanted) return E_INVALIDARG;
    const unknown = guidAt(IID_IUNKNOWN), place = scratch(4);
    const settle = (i: number, object: number, result: number) => {
      memory.writeU32(wanted + i * SIZEOF_MULTI_QI + MQI_OBJECT, object);
      memory.writeU32(wanted + i * SIZEOF_MULTI_QI + MQI_RESULT, result);
    };
    return create(readGuid(emu, clsid), outer, context, unknown.at, place.at, answer => {
      const object = memory.readU32(place.at);
      unknown.free();
      place.free();
      if (FAILED(answer)) {
        for (let i = 0; i < count; i++) settle(i, 0, answer);
        return answer;
      }
      let found = 0;
      const query = (i: number): number | undefined => {
        if (i >= count) return release(object, found === count ? S_OK : found ? CO_S_NOTALLINTERFACES : E_NOINTERFACE);
        const item = wanted + i * SIZEOF_MULTI_QI;
        memory.writeU32(item + MQI_OBJECT, 0);
        return call(object, QUERY_INTERFACE, [memory.readU32(item), item + MQI_OBJECT], result => {
          memory.writeU32(item + MQI_RESULT, result);
          if (!FAILED(result)) found++;
          return query(i + 1);
        });
      };
      return query(0);
    });
  });

  ole32.register('CoRegisterClassObject', 5, () => { // (class, object, context, flags, cookie)
    const [clsid, object, , flags, cookie] = [0, 1, 2, 3, 4].map(arg);
    if (!clsid || !object || !cookie) return E_INVALIDARG;
    registrations.set(++lastCookie, {
      clsid: readGuid(emu, clsid), object, suspended: (flags & REGCLS_SUSPENDED) !== 0, single: (flags & REGCLS_KIND) === REGCLS_SINGLEUSE,
    });
    memory.writeU32(cookie, lastCookie);
    return call(object, ADD_REF, [], () => S_OK);
  });
  ole32.register('CoRevokeClassObject', 1, () => {
    const registered = registrations.get(arg(0));
    if (!registered) return E_INVALIDARG;
    registrations.delete(arg(0));
    return release(registered.object, S_OK);
  });
  for (const [name, suspended] of [['CoSuspendClassObjects', true], ['CoResumeClassObjects', false]] as const) {
    ole32.register(name, 0, () => {
      for (const registered of registrations.values()) registered.suspended = suspended;
      return S_OK;
    });
  }

  // Libraries loaded for their class objects stay until the program ends
  ole32.register('CoLoadLibrary', 2, () => loadLibrary(emu, arg(0) ? memory.readUTF16String(arg(0)) : '', module => module));
  ole32.register('CoFreeLibrary', 1, () => 0);
  ole32.register('CoFreeAllLibraries', 0, () => 0);
  let uses = 0;
  ole32.register('CoAddRefServerProcess', 0, () => ++uses);
  ole32.register('CoReleaseServerProcess', 0, () => (uses = Math.max(0, uses - 1)));
}
