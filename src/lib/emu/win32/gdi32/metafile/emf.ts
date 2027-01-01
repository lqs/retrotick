import type { Emulator } from '../../../emulator';
import { encodeMBCS } from '../../../memory';
import { ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER, MM_ANISOTROPIC, MM_ISOTROPIC } from '../../types';
import { AT_DESCRIPTION, AT_DESCRIPTION_LENGTH, AT_FRAME, AT_PALETTE, AT_SIGNATURE, EMF_HEADER_MIN, EMF_SIGNATURE, PER_MILLIMETER } from './emf-format';
import { EnhancedPlayer, enhancedRecords, freshState, mappingOf, objectsOf, placementIn, type ApplyMapping, type Transform } from './emf-play';
import { recordEnhancedCalls } from './emf-record-calls';
import { EnhancedRecorder } from './emf-recorder';
import { freeBlock, withScratch, type Metafile } from './format';

const ERROR_FILE_NOT_FOUND = 2, ERROR_INVALID_DATA = 13, OBJ_ENHMETADC = 12, AT_LENGTH = 48;
const SAME: Transform = { sx: 1, sy: 1, x: 0, y: 0 };
/** Precision of a scale that is written as two whole numbers */
const FRACTION = 10000;

/** Enhanced metafiles: recording, playing and their form in memory and files */
export function registerEnhancedMetafile(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { memory } = emu, gdi = (name: string, ...args: number[]) => emu.callApi(`GDI32.DLL:${name}`, ...args);
  const recorders = new Map<number, EnhancedRecorder>();
  recordEnhancedCalls(emu, hdc => recorders.get(hdc), () => recorders.values());
  {
    const def = emu.apiDefs.get('GDI32.DLL:GetObjectType')!, { handler } = def;
    def.handler = () => (recorders.has(emu.readArg(0)) ? OBJ_ENHMETADC : handler(emu));
  }

  const fail = (error: number): 0 => { emu.lastError = error; return 0; };
  const metafile = (arg: number) => (emu.handles.getType(emu.readArg(arg)) === 'enhmetafile' ? emu.handles.get<Metafile>(emu.readArg(arg)) : null);
  const store = (bytes: Uint8Array): number => {
    const addr = emu.allocHeap(bytes.length);
    memory.copyFrom(addr, bytes);
    return emu.handles.alloc('enhmetafile', { addr, size: bytes.length } satisfies Metafile);
  };
  const checked = (bytes: Uint8Array): Uint8Array | null => {
    if (bytes.length < EMF_HEADER_MIN) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), size = view.getUint32(AT_LENGTH, true);
    return view.getUint32(AT_SIGNATURE, true) === EMF_SIGNATURE && size <= bytes.length ? bytes.slice(0, size) : null;
  };
  const save = (path: string, bytes: Uint8Array): boolean => emu.fs.writeFile(emu.resolvePath(path), bytes);
  const read = (at: number, wide: boolean) => (wide ? memory.readUTF16String(at) : memory.readCString(at));
  const text = (arg: number, wide: boolean) => (emu.readArg(arg) ? read(emu.readArg(arg), wide) : null);
  const ints = (at: number, count: number) => Array.from({ length: count }, (_, i) => memory.readI32(at + i * 4));

  const create = (file: string | null, frame: number[] | null, description: string): number => {
    const hdc = gdi('CreateCompatibleDC', 0);
    recorders.set(hdc, new EnhancedRecorder(emu, file, frame, description));
    return hdc;
  };
  const close = (hdc: number): number => {
    const recorder = recorders.get(hdc);
    if (!recorder) return fail(ERROR_INVALID_HANDLE);
    const bytes = recorder.finish();
    recorders.delete(hdc);
    gdi('DeleteDC', hdc);
    if (recorder.file) save(recorder.file, bytes);
    return store(bytes);
  };

  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    gdi32.register(`CreateEnhMetaFile${suffix}`, 4, () => { // (reference dc, file, frame, description)
      const frame = emu.readArg(2), about = emu.readArg(3);
      let description = '';
      if (about) { // the program and the picture, and a zero behind each of them
        const first = read(about, wide), second = read(about + (wide ? first.length * 2 + 2 : encodeMBCS(first).length + 1), wide);
        description = `${first}\0${second}\0\0`;
      }
      return create(text(1, wide), frame ? ints(frame, 4) : null, description);
    });
    gdi32.register(`CopyEnhMetaFile${suffix}`, 2, () => {
      const file = metafile(0), path = text(1, wide);
      if (!file) return fail(ERROR_INVALID_HANDLE);
      const bytes = memory.slice(file.addr, file.size);
      if (path && !save(path, bytes)) return 0;
      return store(bytes);
    });
    gdi32.register(`GetEnhMetaFile${suffix}`, 1, () => {
      const path = emu.resolvePath(text(0, wide) ?? ''), info = emu.fs.findFile(path, emu.additionalFiles);
      if (!info) return fail(ERROR_FILE_NOT_FOUND);
      const complete = emu.suspendCall();
      const load = emu.fs.fetchFileData(info, emu.additionalFiles, path).then(data => {
        const bytes = data && checked(new Uint8Array(data));
        return bytes ? store(bytes) : fail(ERROR_INVALID_DATA);
      }, () => fail(ERROR_INVALID_DATA));
      void load.then(handle => complete(() => handle));
      return undefined;
    });
    gdi32.register(`GetEnhMetaFileDescription${suffix}`, 3, () => { // (metafile, room, buffer)
      const file = metafile(0), room = emu.readArg(1), buffer = emu.readArg(2);
      if (!file) return fail(ERROR_INVALID_HANDLE);
      const length = memory.readU32(file.addr + AT_DESCRIPTION_LENGTH), at = file.addr + memory.readU32(file.addr + AT_DESCRIPTION);
      if (!length || at === file.addr) return 0;
      const characters = Array.from({ length }, (_, i) => memory.readU16(at + i * 2));
      const units = wide ? characters : [...encodeMBCS(String.fromCharCode(...characters))];
      if (!buffer) return units.length;
      units.slice(0, room).forEach((unit, i) => (wide ? memory.writeU16(buffer + i * 2, unit) : memory.writeU8(buffer + i, unit)));
      return Math.min(room, units.length);
    });
  }

  gdi32.register('CloseEnhMetaFile', 1, () => close(emu.readArg(0)));
  gdi32.register('DeleteEnhMetaFile', 1, () => {
    const file = metafile(0);
    if (!file) return fail(ERROR_INVALID_HANDLE);
    freeBlock(emu, file.addr);
    emu.handles.free(emu.readArg(0));
    return 1;
  });
  /** Copies a part of the metafile; without a buffer the answer is its size */
  const copyOut = (at: number, size: number, room: number, buffer: number): number => {
    if (!buffer) return size;
    memory.copyFrom(buffer, memory.slice(at, Math.min(size, room)));
    return Math.min(size, room);
  };
  gdi32.register('GetEnhMetaFileBits', 3, () => { // (metafile, room, buffer)
    const file = metafile(0);
    if (!file) return fail(ERROR_INVALID_HANDLE);
    return emu.readArg(2) && emu.readArg(1) < file.size ? fail(ERROR_INVALID_PARAMETER) : copyOut(file.addr, file.size, emu.readArg(1), emu.readArg(2));
  });
  gdi32.register('SetEnhMetaFileBits', 2, () => { // (size, data)
    const bytes = checked(memory.slice(emu.readArg(1), emu.readArg(0)));
    return bytes ? store(bytes) : fail(ERROR_INVALID_DATA);
  });
  gdi32.register('GetEnhMetaFileHeader', 3, () => {
    const file = metafile(0);
    if (!file) return fail(ERROR_INVALID_HANDLE);
    const at = memory.readU32(file.addr + AT_DESCRIPTION), size = Math.min(memory.readU32(file.addr + 4), at || Infinity);
    return copyOut(file.addr, size, emu.readArg(1), emu.readArg(2));
  });
  gdi32.register('GetEnhMetaFilePaletteEntries', 3, () => { // (metafile, number of entries, entries)
    const file = metafile(0);
    if (!file) return fail(ERROR_INVALID_HANDLE);
    const count = memory.readU32(file.addr + AT_PALETTE), end = enhancedRecords(emu, file).pop()!;
    return count ? copyOut(end + memory.readU32(end + 12), count * 4, emu.readArg(1) * 4, emu.readArg(2)) >> 2 : 0;
  });

  // --- Playing ---

  /** In another enhanced metafile the mapping has to be recorded as well */
  const applyRecorded = (hdc: number): ApplyMapping => (_, { sx, sy, x, y }) => {
    gdi('SetMapMode', hdc, MM_ANISOTROPIC);
    gdi('SetWindowOrgEx', hdc, 0, 0, 0);
    gdi('SetViewportOrgEx', hdc, Math.round(x), Math.round(y), 0);
    gdi('SetWindowExtEx', hdc, FRACTION, FRACTION, 0);
    gdi('SetViewportExtEx', hdc, Math.round(sx * FRACTION) || 1, Math.round(sy * FRACTION) || 1, 0);
  };
  const players = new Map<number, EnhancedPlayer>();
  /** Everything for playing in a box; `box` is in logical units */
  const begin = (hdc: number, file: Metafile, box: number[], table: number, apply?: ApplyMapping) => {
    const objects = objectsOf(emu, file.addr), dc = emu.getDC(hdc)!, placement = placementIn(emu, file.addr, box, mappingOf(dc));
    memory.copyFrom(table, new Uint8Array(objects * 4));
    memory.writeU32(table, emu.readArg(1));
    const restore = freshState(emu, hdc, table, objects);
    const player = new EnhancedPlayer(emu, hdc, file.addr, placement, apply ?? (recorders.has(hdc) ? applyRecorded(hdc) : undefined));
    players.set(table, player);
    return { player, objects, end: () => { players.delete(table); player.end(); restore(); } };
  };
  const tableSize = (file: Metafile) => Math.max(4, objectsOf(emu, file.addr) * 4);
  const playAll = (hdc: number, file: Metafile, box: number[], apply?: ApplyMapping): boolean => withScratch(emu, tableSize(file), table => {
    const { player, objects, end } = begin(hdc, file, box, table, apply);
    let well = true;
    for (const record of enhancedRecords(emu, file).slice(1)) well = player.play(record, table, objects) && well;
    end();
    return well;
  });

  gdi32.register('PlayEnhMetaFile', 3, () => { // (dc, metafile, box)
    const hdc = emu.readArg(0), file = metafile(1), box = emu.readArg(2);
    if (!file || !emu.getDC(hdc)) return fail(ERROR_INVALID_HANDLE);
    if (!box) return fail(ERROR_INVALID_PARAMETER);
    playAll(hdc, file, ints(box, 4));
    return 1;
  });
  gdi32.register('PlayEnhMetaFileRecord', 4, () => { // (dc, table, record, number of objects)
    const [hdc, table, record, objects] = [0, 1, 2, 3].map(i => emu.readArg(i)), playing = players.get(table);
    if (!record || !emu.getDC(hdc)) return 0;
    if (playing) return playing.play(record, table, objects) ? 1 : 0;
    const player = new EnhancedPlayer(emu, hdc, null, SAME), well = player.play(record, table, objects);
    player.end();
    return well ? 1 : 0;
  });
  gdi32.register('EnumEnhMetaFile', 5, () => { // (dc, metafile, callback, data, box)
    const hdc = emu.readArg(0), file = metafile(1), callback = emu.readArg(2), data = emu.readArg(3), box = emu.readArg(4);
    if (!file || !callback) return fail(ERROR_INVALID_HANDLE);
    if (hdc && (!box || !emu.getDC(hdc))) return fail(ERROR_INVALID_PARAMETER);
    const table = emu.allocHeap(tableSize(file)), records = enhancedRecords(emu, file), objects = objectsOf(emu, file.addr);
    const playing = hdc ? begin(hdc, file, ints(box, 4), table) : null;
    if (!playing) { memory.copyFrom(table, new Uint8Array(tableSize(file))); memory.writeU32(table, emu.readArg(1)); }
    const end = (result: number) => { playing?.end(); freeBlock(emu, table); return result; };
    const next = (i: number, result: number): number | undefined => (i >= records.length ? end(result)
      : emu.tailCall(callback, [hdc, table, records[i], objects, data], answer => (answer ? next(i + 1, answer) : end(0))));
    return next(0, 1);
  });

  // --- From and to the metafiles of Windows 3 ---

  gdi32.register('SetWinMetaFileBits', 4, () => { // (size, data, reference dc, METAFILEPICT)
    const picture = emu.readArg(3), source = gdi('SetMetaFileBitsEx', emu.readArg(0), emu.readArg(1));
    if (!source) return fail(ERROR_INVALID_DATA);
    const [mode, width, height] = picture ? ints(picture, 3) : [MM_ANISOTROPIC, 0, 0], free = mode === MM_ANISOTROPIC || mode === MM_ISOTROPIC;
    const sized = free && width > 0 && height > 0, hdc = create(null, sized ? [0, 0, width, height] : null, '');
    gdi('SetMapMode', hdc, mode);
    if (free) {
      const millimeters = [gdi('GetDeviceCaps', hdc, 4), gdi('GetDeviceCaps', hdc, 6)], screen = [emu.screenWidth, emu.screenHeight];
      const extent = sized ? [width, height].map((value, i) => Math.max(1, Math.round(value * screen[i] / (millimeters[i] * PER_MILLIMETER)))) : screen;
      gdi('SetViewportExtEx', hdc, extent[0], extent[1], 0);
      gdi('SetWindowExtEx', hdc, extent[0], extent[1], 0);
    }
    gdi('PlayMetaFile', hdc, source);
    gdi('DeleteMetaFile', source);
    return close(hdc);
  });
  gdi32.register('GetWinMetaFileBits', 5, () => { // (metafile, room, buffer, mapping mode, reference dc)
    const file = metafile(0), room = emu.readArg(1), buffer = emu.readArg(2), mode = emu.readArg(3);
    if (!file) return fail(ERROR_INVALID_HANDLE);
    const [left, top, right, bottom] = ints(file.addr + AT_FRAME, 4), width = right - left || 1, height = bottom - top || 1, hdc = gdi('CreateMetaFileA', 0);
    gdi('SetMapMode', hdc, mode);
    // What plays it chooses the size: the picture is described by the window alone
    playAll(hdc, file, [0, 0, width, height], (_, { sx, sy, x, y }) => {
      gdi('SetWindowOrgEx', hdc, Math.round(-x / sx), Math.round(-y / sy), 0);
      gdi('SetWindowExtEx', hdc, Math.round(width / sx) || 1, Math.round(height / sy) || 1, 0);
    });
    const made = gdi('CloseMetaFile', hdc), size = gdi('GetMetaFileBitsEx', made, 0, 0);
    const result = !buffer ? size : room < size ? fail(ERROR_INVALID_PARAMETER) : gdi('GetMetaFileBitsEx', made, size, buffer);
    gdi('DeleteMetaFile', made);
    return result;
  });
}
