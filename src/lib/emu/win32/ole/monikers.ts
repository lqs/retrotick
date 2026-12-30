import type { Emulator } from '../../emulator';
import { ComClass } from '../com-class';
import { allocWideString, fileTimeNow, parseGuid, unknownMethods, writeU64, type Counted } from './com-helpers';
import {
  E_INVALIDARG, E_NOTIMPL, IID_IBINDCTX, IID_IMONIKER, IID_IPERSIST, IID_IPERSISTSTREAM, IID_IRUNNINGOBJECTTABLE, MKSYS_FILEMONIKER,
  MK_E_NOOBJECT, MK_E_UNAVAILABLE, ROTFLAGS_REGISTRATIONKEEPSALIVE, SIZEOF_BIND_OPTS, STGM_READWRITE, S_FALSE, S_OK,
} from './constants';

const CLSID_FILE_MONIKER = '00000303-0000-0000-c000-000000000046';
const ADDREF_SLOT = 4, RELEASE_SLOT = 8;

interface FileMoniker extends Counted { path: string }
interface Running { object: number; path: string; strong: boolean; changed: bigint }
interface BindContext extends Counted { options: Uint8Array; parameters: Map<string, number> }

/** File monikers, bind contexts and the table of running objects of this process */
export function registerMonikers(emu: Emulator): void {
  const ole32 = emu.registerDll('OLE32.DLL'), { memory } = emu;
  const running = new Map<number, Running>();
  let lastRegistration = 0;

  const failing = (result: number, output: number) => () => {
    if (emu.readArg(output)) memory.writeU32(emu.readArg(output), 0);
    return result;
  };
  /** Call AddRef or Release of an object of the program, then return `result` */
  const count = (object: number, slot: number, result: number) =>
    emu.tailCall(memory.readU32(memory.readU32(object) + slot), [object], () => result);
  const findRunning = (path: string | undefined) => [...running.values()].find(entry => entry.path.toLowerCase() === path?.toLowerCase());
  const giveObject = (path: string | undefined, result: number) => {
    const entry = findRunning(path);
    memory.writeU32(result, entry?.object ?? 0);
    return entry ? count(entry.object, ADDREF_SLOT, S_OK) : MK_E_UNAVAILABLE;
  };

  const monikers: ComClass<FileMoniker> = new ComClass<FileMoniker>(emu, 'IMoniker', [3, 1, 1, 2, 1, 2, 3, 2, 5, 5, 5, 4, 3, 2, 2, 4, 4, 2, 3, 3, 4, 6, 2], get => ({
    ...unknownMethods(emu, [IID_IMONIKER, IID_IPERSISTSTREAM, IID_IPERSIST], get, (_, address) => monikers.delete(address)),
    3: () => { memory.copyFrom(emu.readArg(1), parseGuid(CLSID_FILE_MONIKER)!); return S_OK; }, // GetClassID
    4: () => S_FALSE, // IsDirty
    5: () => E_NOTIMPL, // Load
    6: () => E_NOTIMPL, // Save
    7: () => E_NOTIMPL, // GetSizeMax
    8: failing(MK_E_NOOBJECT, 4), // BindToObject
    9: failing(MK_E_NOOBJECT, 4), // BindToStorage
    10: failing(S_OK, 4), // Reduce
    11: failing(E_NOTIMPL, 3), // ComposeWith
    12: failing(S_OK, 2), // Enum: not made of parts
    13: () => monikers.get(emu.readArg(1))?.path.toLowerCase() === get().path.toLowerCase() ? S_OK : S_FALSE, // IsEqual
    14: () => { // Hash
      memory.writeU32(emu.readArg(1), [...get().path.toLowerCase()].reduce((hash, c) => (Math.imul(hash, 3) ^ c.charCodeAt(0)) >>> 0, 0));
      return S_OK;
    },
    15: () => findRunning(get().path) ? S_OK : S_FALSE, // IsRunning
    16: () => { // GetTimeOfLastChange
      const entry = findRunning(get().path);
      if (entry) writeU64(emu, emu.readArg(3), entry.changed);
      return entry ? S_OK : MK_E_UNAVAILABLE;
    },
    17: failing(E_NOTIMPL, 1), // Inverse
    18: failing(E_NOTIMPL, 2), // CommonPrefixWith
    19: failing(E_NOTIMPL, 2), // RelativePathTo
    20: () => { memory.writeU32(emu.readArg(3), allocWideString(emu, get().path)); return S_OK; }, // GetDisplayName
    21: failing(E_NOTIMPL, 5), // ParseDisplayName
    22: () => { if (emu.readArg(1)) memory.writeU32(emu.readArg(1), MKSYS_FILEMONIKER); return S_OK; }, // IsSystemMoniker
  }));

  const tables: ComClass<Counted> = new ComClass<Counted>(emu, 'IRunningObjectTable', [3, 1, 1, 5, 2, 2, 3, 3, 3, 2], get => ({
    ...unknownMethods(emu, [IID_IRUNNINGOBJECTTABLE], get, (_, address) => tables.delete(address)),
    3: () => { // Register(flags, object, moniker, registration)
      const object = emu.readArg(2), path = monikers.get(emu.readArg(3))?.path;
      if (!object || path === undefined) return E_INVALIDARG;
      const strong = !!(emu.readArg(1) & ROTFLAGS_REGISTRATIONKEEPSALIVE);
      running.set(++lastRegistration, { object, path, strong, changed: fileTimeNow() });
      memory.writeU32(emu.readArg(4), lastRegistration);
      return strong ? count(object, ADDREF_SLOT, S_OK) : S_OK;
    },
    4: () => { // Revoke(registration)
      const entry = running.get(emu.readArg(1));
      if (!entry) return E_INVALIDARG;
      running.delete(emu.readArg(1));
      return entry.strong ? count(entry.object, RELEASE_SLOT, S_OK) : S_OK;
    },
    5: () => findRunning(monikers.get(emu.readArg(1))?.path) ? S_OK : S_FALSE, // IsRunning
    6: () => giveObject(monikers.get(emu.readArg(1))?.path, emu.readArg(2)), // GetObject
    7: () => { // NoteChangeTime(registration, time)
      const entry = running.get(emu.readArg(1)), at = emu.readArg(2);
      if (entry) entry.changed = BigInt(memory.readU32(at)) | BigInt(memory.readU32(at + 4)) << 32n;
      return S_OK;
    },
    8: () => { // GetTimeOfLastChange(moniker, time)
      const entry = findRunning(monikers.get(emu.readArg(1))?.path);
      if (entry) writeU64(emu, emu.readArg(2), entry.changed);
      return entry ? S_OK : MK_E_UNAVAILABLE;
    },
    9: failing(E_NOTIMPL, 1), // EnumRunning
  }));

  const contexts: ComClass<BindContext> = new ComClass<BindContext>(emu, 'IBindCtx', [3, 1, 1, 2, 2, 1, 2, 2, 2, 3, 3, 2, 2], get => ({
    ...unknownMethods(emu, [IID_IBINDCTX], get, (_, address) => contexts.delete(address)),
    3: () => S_OK, // RegisterObjectBound
    4: () => S_OK, // RevokeObjectBound
    5: () => S_OK, // ReleaseBoundObjects
    6: () => { // SetBindOptions
      const at = emu.readArg(1);
      get().options.set(memory.slice(at, Math.min(memory.readU32(at), SIZEOF_BIND_OPTS)));
      return S_OK;
    },
    7: () => { // GetBindOptions
      const at = emu.readArg(1), size = Math.min(memory.readU32(at), SIZEOF_BIND_OPTS);
      memory.copyFrom(at + 4, get().options.subarray(4, size));
      return S_OK;
    },
    8: () => { memory.writeU32(emu.readArg(1), tables.create({ references: 1 })); return S_OK; }, // GetRunningObjectTable
    9: () => { // RegisterObjectParam(key, object)
      get().parameters.set(memory.readUTF16String(emu.readArg(1)), emu.readArg(2));
      return count(emu.readArg(2), ADDREF_SLOT, S_OK);
    },
    10: () => { // GetObjectParam(key, object)
      const object = get().parameters.get(memory.readUTF16String(emu.readArg(1))) ?? 0;
      memory.writeU32(emu.readArg(2), object);
      return object ? count(object, ADDREF_SLOT, S_OK) : E_INVALIDARG;
    },
    11: failing(E_NOTIMPL, 1), // EnumObjectParam
    12: () => { // RevokeObjectParam(key)
      const key = memory.readUTF16String(emu.readArg(1)), object = get().parameters.get(key);
      if (!object) return S_FALSE;
      get().parameters.delete(key);
      return count(object, RELEASE_SLOT, S_OK);
    },
  }));

  ole32.register('CreateFileMoniker', 2, () => {
    memory.writeU32(emu.readArg(1), monikers.create({ references: 1, path: memory.readUTF16String(emu.readArg(0)) }));
    return S_OK;
  });
  ole32.register('GetRunningObjectTable', 2, () => {
    memory.writeU32(emu.readArg(1), tables.create({ references: 1 }));
    return S_OK;
  });
  ole32.register('CreateBindCtx', 2, () => {
    const options = new Uint8Array(SIZEOF_BIND_OPTS), view = new DataView(options.buffer);
    view.setUint32(0, SIZEOF_BIND_OPTS, true);
    view.setUint32(8, STGM_READWRITE, true);
    memory.writeU32(emu.readArg(1), contexts.create({ references: 1, options, parameters: new Map() }));
    return S_OK;
  });
}
