import type { Emulator } from '../../emulator';
import { decodeMBCS, encodeMBCS } from '../../memory';
import { ComClass } from '../com-class';
import { allocWideString, fileTimeNow, unknownMethods, type Counted } from './com-helpers';
import { isCompoundFile, nameKey, newStorage, newStream, readCompoundFile, resizeStream, streamContents, type StorageNode } from './compound-file';
import {
  E_INVALIDARG, IID_IMALLOC, SIZEOF_GUID, STGM_CREATE, STGM_DELETEONRELEASE, STG_E_FILEALREADYEXISTS, STG_E_FILENOTFOUND, S_FALSE, S_OK,
} from './constants';
import { Storages } from './storage';
import { Streams } from './stream';

/** Streams in which OLE keeps the clipboard format and the names of an object's type */
const COMPOBJ_STREAM = '\u0001CompObj';
const COMPOBJ_HEADER_SIZE = 28, FORMAT_NAME = 0, FORMAT_NUMBER = 0xFFFFFFFF;
const READ_METHOD = 3, WRITE_METHOD = 4;

/** Structured storage, memory streams and the task allocator of OLE32 */
export function registerStorage(emu: Emulator): void {
  const ole32 = emu.registerDll('OLE32.DLL'), { memory } = emu;
  const streams = new Streams(emu), storages = new Storages(emu, streams);
  const now = (node: StorageNode): StorageNode => { node.created = node.modified = fileTimeNow(); return node; };

  // CoGetMalloc(context, result)
  let allocator = 0;
  const mallocs = new ComClass<Counted>(emu, 'IMalloc', [3, 1, 1, 2, 3, 2, 2, 2, 1], get => ({
    ...unknownMethods(emu, [IID_IMALLOC], get, () => { get().references = 1; }), // there is one for the whole program
    3: () => emu.allocHeap(emu.readArg(1)),
    4: () => {
      const block = emu.readArg(1), size = emu.readArg(2);
      return !block ? emu.allocHeap(size) : size ? emu.reallocHeap(block, size) : 0;
    },
    5: () => 0,
    6: () => (emu.readArg(1) ? emu.heapSize(emu.readArg(1)) : 0xFFFFFFFF),
    7: () => 1,
    8: () => 0,
  }));
  emu.taskAllocator = result => {
    allocator ||= mallocs.create({ references: 1 });
    memory.writeU32(result, allocator);
    return S_OK;
  };
  ole32.register('CoGetMalloc', 2, () => emu.taskAllocator(emu.readArg(1)));

  // Streams over memory
  ole32.register('CreateStreamOnHGlobal', 3, () => {
    memory.writeU32(emu.readArg(2), streams.open(streams.fromGlobal(emu.readArg(0)), 0));
    return S_OK;
  });
  ole32.register('CreateILockBytesOnHGlobal', 3, () => {
    memory.writeU32(emu.readArg(2), streams.lockBytes.create({ node: streams.fromGlobal(emu.readArg(0)), references: 1 }));
    return S_OK;
  });
  const globalOf = (of: typeof streams.streams | typeof streams.lockBytes) => () => {
    const object = of.get(emu.readArg(0));
    memory.writeU32(emu.readArg(1), object ? streams.toGlobal(object.node) : 0);
    return object ? S_OK : E_INVALIDARG;
  };
  ole32.register('GetHGlobalFromStream', 2, globalOf(streams.streams));
  ole32.register('GetHGlobalFromILockBytes', 2, globalOf(streams.lockBytes));

  // Compound files
  const load = (path: string, complete: (file: Uint8Array | null) => number): undefined => {
    const file = emu.fs.findFile(path, emu.additionalFiles), done = emu.suspendCall();
    const data = file ? emu.fs.fetchFileData(file, emu.additionalFiles, path).catch(() => null) : Promise.resolve(null);
    void data.then(buffer => done(() => complete(buffer && new Uint8Array(buffer))));
  };
  let temporary = 0;
  ole32.register('StgCreateDocfile', 4, () => { // (name, mode, reserved, result)
    const name = emu.readArg(0), mode = emu.readArg(1), result = emu.readArg(3);
    const path = name ? emu.resolvePath(memory.readUTF16String(name)) : `C:\\TEMP\\~DF${(++temporary).toString(16).padStart(4, '0').toUpperCase()}.tmp`;
    memory.writeU32(result, 0);
    if (name && !(mode & STGM_CREATE) && emu.fs.findFile(path, emu.additionalFiles)) return STG_E_FILEALREADYEXISTS;
    if (!emu.fs.createEmptyFile(path)) return STG_E_FILENOTFOUND;
    const remove = mode & STGM_DELETEONRELEASE ? () => { emu.fs.deleteFile(path); } : undefined;
    memory.writeU32(result, storages.openFile(now(newStorage('')), mode, path, remove));
    return S_OK;
  });
  ole32.register('StgOpenStorage', 6, () => { // (name, priority, mode, exclude, reserved, result)
    const path = emu.resolvePath(memory.readUTF16String(emu.readArg(0))), mode = emu.readArg(2), result = emu.readArg(5);
    memory.writeU32(result, 0);
    return load(path, file => {
      const root = file && readCompoundFile(file);
      if (!root) return file ? STG_E_FILEALREADYEXISTS : STG_E_FILENOTFOUND; // the first: not a compound file
      memory.writeU32(result, storages.openFile(root, mode, path));
      return S_OK;
    });
  });
  ole32.register('StgIsStorageFile', 1, () => load(emu.resolvePath(memory.readUTF16String(emu.readArg(0))),
    file => (!file ? STG_E_FILENOTFOUND : isCompoundFile(file) ? S_OK : S_FALSE)));
  ole32.register('StgCreateDocfileOnILockBytes', 4, () => {
    const bytes = streams.lockBytes.get(emu.readArg(0));
    memory.writeU32(emu.readArg(3), bytes ? storages.openBytes(now(newStorage('')), emu.readArg(1), bytes.node) : 0);
    return bytes ? S_OK : E_INVALIDARG;
  });
  ole32.register('StgOpenStorageOnILockBytes', 6, () => {
    const bytes = streams.lockBytes.get(emu.readArg(0)), root = bytes && readCompoundFile(streamContents(bytes.node));
    memory.writeU32(emu.readArg(5), root ? storages.openBytes(root, emu.readArg(2), bytes.node) : 0);
    return root ? S_OK : STG_E_FILEALREADYEXISTS;
  });
  ole32.register('StgIsStorageILockBytes', 1, () => {
    const bytes = streams.lockBytes.get(emu.readArg(0));
    return bytes && isCompoundFile(streamContents(bytes.node)) ? S_OK : S_FALSE;
  });
  ole32.register('StgSetTimes', 4, () => S_OK);

  // The class of a storage
  ole32.register('WriteClassStg', 2, () => {
    const storage = storages.storages.get(emu.readArg(0));
    if (!storage) return E_INVALIDARG;
    storage.node.clsid = memory.slice(emu.readArg(1), SIZEOF_GUID).slice();
    return S_OK;
  });
  ole32.register('ReadClassStg', 2, () => {
    const storage = storages.storages.get(emu.readArg(0));
    if (!storage) return E_INVALIDARG;
    memory.copyFrom(emu.readArg(1), storage.node.clsid);
    return S_OK;
  });
  const callStream = (method: number, buffer: number) => {
    const stream = emu.readArg(0), entry = memory.readU32(memory.readU32(stream) + method * 4);
    return emu.tailCall(entry, [stream, buffer, SIZEOF_GUID, 0], result => result);
  };
  ole32.register('WriteClassStm', 2, () => callStream(WRITE_METHOD, emu.readArg(1)));
  ole32.register('ReadClassStm', 2, () => callStream(READ_METHOD, emu.readArg(1)));

  // WriteFmtUserTypeStg(storage, format, user type)
  ole32.register('WriteFmtUserTypeStg', 3, () => {
    const storage = storages.storages.get(emu.readArg(0)), format = emu.readArg(1);
    if (!storage) return E_INVALIDARG;
    const type = emu.readArg(2) ? memory.readUTF16String(emu.readArg(2)) : '';
    const node = newStream(COMPOBJ_STREAM), name = emu.windowMessageName(format);
    const text = (value: string) => { const bytes = [...encodeMBCS(value), 0]; return [...u32(bytes.length), ...bytes]; };
    const u32 = (value: number) => [value & 255, (value >>> 8) & 255, (value >>> 16) & 255, value >>> 24];
    const bytes = [
      1, 0, 0xFE, 0xFF, 3, 10, 0, 0, ...u32(0xFFFFFFFF), ...storage.node.clsid, ...text(type),
      ...(name ? text(name) : format ? [...u32(FORMAT_NUMBER), ...u32(format)] : u32(FORMAT_NAME)), ...u32(0),
    ];
    resizeStream(node, bytes.length);
    node.data.set(bytes);
    storage.node.children.set(nameKey(COMPOBJ_STREAM), node);
    return S_OK;
  });
  ole32.register('ReadFmtUserTypeStg', 3, () => { // (storage, format, user type)
    const node = storages.storages.get(emu.readArg(0))?.node.children.get(nameKey(COMPOBJ_STREAM)), type = emu.readArg(2);
    if (node?.kind !== 'stream' || node.size < COMPOBJ_HEADER_SIZE + 4) return STG_E_FILENOTFOUND;
    const view = new DataView(node.data.buffer, node.data.byteOffset, node.size);
    const text = (at: number) => {
      const length = view.getUint32(at, true);
      return decodeMBCS(node.data.subarray(at + 4, Math.min(node.size, at + 4 + length))).split('\0')[0];
    };
    const formatAt = COMPOBJ_HEADER_SIZE + 4 + view.getUint32(COMPOBJ_HEADER_SIZE, true);
    if (type) memory.writeU32(type, allocWideString(emu, text(COMPOBJ_HEADER_SIZE)));
    if (emu.readArg(1) && formatAt + 8 <= node.size) {
      const length = view.getUint32(formatAt, true);
      const format = length >= FORMAT_NUMBER - 1 ? view.getUint32(formatAt + 4, true) : length ? emu.registerWindowMessage!(text(formatAt)) : 0;
      memory.writeU32(emu.readArg(1), format);
    }
    return S_OK;
  });
}
