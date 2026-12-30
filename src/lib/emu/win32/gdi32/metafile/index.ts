import type { Emulator } from '../../../emulator';
import {
  DISK_METAFILE, freeBlock, HEADER_SIZE, HEADER_WORDS, OBJECTS_AT, PLACEABLE_HEADER_SIZE, PLACEABLE_KEY, SIZE_AT, type Metafile,
} from './format';
import { keepObjects, playMetafile, playRecord, recordsOf } from './play';
import { recordCalls } from './record-calls';
import { Recorder } from './recorder';

const ERROR_FILE_NOT_FOUND = 2, ERROR_INVALID_HANDLE = 6, ERROR_INVALID_DATA = 13;
const OBJ_METADC = 4, TECHNOLOGY = 2, DT_METAFILE = 5;

/** Windows metafiles: recording in a device context of their own, playing, and their form in memory and files */
export function registerMetafile(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { memory } = emu;
  const recorders = new Map<number, Recorder>();
  recordCalls(emu, hdc => recorders.get(hdc), () => recorders.values());

  for (const [name, answer] of [
    ['GetObjectType', () => OBJ_METADC], ['GetDeviceCaps', () => (emu.readArg(1) === TECHNOLOGY ? DT_METAFILE : 0)],
  ] as const) {
    const def = emu.apiDefs.get(`GDI32.DLL:${name}`)!, { handler } = def;
    def.handler = () => (recorders.has(emu.readArg(0)) ? answer() : handler(emu));
  }

  const fail = (error: number): 0 => { emu.lastError = error; return 0; };
  const metafile = (arg: number) => (emu.handles.getType(emu.readArg(arg)) === 'metafile' ? emu.handles.get<Metafile>(emu.readArg(arg)) : null);
  const store = (bytes: Uint8Array): number => {
    const addr = emu.allocHeap(bytes.length);
    memory.copyFrom(addr, bytes);
    return emu.handles.alloc('metafile', { addr, size: bytes.length } satisfies Metafile);
  };
  /** The bytes of a metafile when they are one */
  const checked = (bytes: Uint8Array): Uint8Array | null => {
    if (bytes.length < HEADER_SIZE) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    return view.getUint16(2, true) === HEADER_WORDS && view.getUint32(SIZE_AT, true) * 2 <= bytes.length ? bytes.slice(0, view.getUint32(SIZE_AT, true) * 2) : null;
  };
  const save = (path: string, bytes: Uint8Array): boolean => {
    const copy = bytes.slice();
    copy[0] = DISK_METAFILE;
    return emu.fs.writeFile(emu.resolvePath(path), copy);
  };
  const readName = (arg: number, wide: boolean) => {
    const at = emu.readArg(arg);
    return at ? (wide ? memory.readUTF16String(at) : memory.readCString(at)) : null;
  };

  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    gdi32.register(`CreateMetaFile${suffix}`, 1, () => {
      const hdc = emu.callApi('GDI32.DLL:CreateCompatibleDC', 0);
      recorders.set(hdc, new Recorder(emu, readName(0, wide)));
      return hdc;
    });
    gdi32.register(`CopyMetaFile${suffix}`, 2, () => {
      const file = metafile(0), path = readName(1, wide);
      if (!file) return fail(ERROR_INVALID_HANDLE);
      const bytes = memory.slice(file.addr, file.size);
      if (path && !save(path, bytes)) return 0;
      return store(bytes);
    });
    gdi32.register(`GetMetaFile${suffix}`, 1, () => {
      const path = emu.resolvePath(readName(0, wide) ?? ''), info = emu.fs.findFile(path, emu.additionalFiles);
      if (!info) return fail(ERROR_FILE_NOT_FOUND);
      const complete = emu.suspendCall();
      const load = emu.fs.fetchFileData(info, emu.additionalFiles, path).then(data => {
        const bytes = data && new Uint8Array(data);
        const placeable = bytes && bytes.length > PLACEABLE_HEADER_SIZE && new DataView(data).getUint32(0, true) === PLACEABLE_KEY;
        const file = bytes && !placeable ? checked(bytes) : null; // Windows does not know the header of placeable files either
        return file ? store(file) : fail(ERROR_INVALID_DATA);
      });
      load.then(handle => complete?.(() => handle));
      return undefined;
    });
  }

  gdi32.register('CloseMetaFile', 1, () => {
    const hdc = emu.readArg(0), recorder = recorders.get(hdc);
    if (!recorder) return fail(ERROR_INVALID_HANDLE);
    recorders.delete(hdc);
    emu.callApi('GDI32.DLL:DeleteDC', hdc);
    const bytes = recorder.finish();
    if (recorder.file) save(recorder.file, bytes);
    return store(bytes);
  });
  gdi32.register('DeleteMetaFile', 1, () => {
    const file = metafile(0);
    if (!file) return fail(ERROR_INVALID_HANDLE);
    freeBlock(emu, file.addr);
    emu.handles.free(emu.readArg(0));
    return 1;
  });
  gdi32.register('GetMetaFileBitsEx', 3, () => { // (metafile, size, buffer)
    const file = metafile(0), buffer = emu.readArg(2);
    if (!file) return fail(ERROR_INVALID_HANDLE);
    if (!buffer) return file.size;
    const size = Math.min(file.size, emu.readArg(1));
    memory.copyFrom(buffer, memory.slice(file.addr, size));
    return size;
  });
  gdi32.register('SetMetaFileBitsEx', 2, () => { // (size, data)
    const bytes = checked(memory.slice(emu.readArg(1), emu.readArg(0)));
    return bytes ? store(bytes) : fail(ERROR_INVALID_DATA);
  });

  gdi32.register('PlayMetaFile', 2, () => { // (hdc, metafile)
    const file = metafile(1);
    if (!file || !emu.getDC(emu.readArg(0))) return fail(ERROR_INVALID_HANDLE);
    playMetafile(emu, emu.readArg(0), file);
    return 1;
  });
  gdi32.register('PlayMetaFileRecord', 4, () => // (hdc, table, record, number of objects)
    (playRecord(emu, emu.readArg(0), emu.readArg(1), emu.readArg(2), emu.readArg(3)) ? 1 : 0));
  gdi32.register('EnumMetaFile', 4, () => { // (hdc, metafile, callback, data)
    const hdc = emu.readArg(0), file = metafile(1), callback = emu.readArg(2), data = emu.readArg(3);
    if (!file || !callback) return fail(ERROR_INVALID_HANDLE);
    const objects = memory.readU16(file.addr + OBJECTS_AT), records = recordsOf(emu, file);
    const table = emu.allocHeap(Math.max(objects * 4, 4)), restore = keepObjects(emu, hdc, table, objects);
    const end = (result: number) => { restore(); freeBlock(emu, table); return result; };
    const next = (i: number): number | undefined => (i >= records.length ? end(1)
      : emu.tailCall(callback, [hdc, table, records[i], objects, data], answer => (answer ? next(i + 1) : end(0))));
    return next(0);
  });

  // Enhanced metafiles are not emulated
  for (const [name, args] of [['SetEnhMetaFileBits', 2], ['SetWinMetaFileBits', 4], ['GetEnhMetaFileBits', 3], ['GetEnhMetaFileHeader', 3],
    ['GetEnhMetaFilePaletteEntries', 3], ['GetWinMetaFileBits', 5], ['PlayEnhMetaFile', 3], ['CopyEnhMetaFileA', 2], ['CopyEnhMetaFileW', 2],
    ['GetEnhMetaFileDescriptionW', 3]] as const) gdi32.register(name, args, () => 0);
  gdi32.register('DeleteEnhMetaFile', 1, () => 1);
}
