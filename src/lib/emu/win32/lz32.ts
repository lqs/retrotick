import type { Emulator } from '../emulator';
import { storedPath, isMemoryPath, type OpenFile } from '../file-manager';

const LZERROR_BADINHANDLE = 0xFFFFFFFF, LZERROR_BADOUTHANDLE = 0xFFFFFFFE;
const OF_WRITE = 1, OF_READWRITE = 2, OF_CREATE = 0x1000, OF_EXIST = 0x4000;
const GENERIC_READ = 0x80000000, GENERIC_WRITE = 0x40000000;
const ERROR_FILE_NOT_FOUND = 2, ERROR_PATH_NOT_FOUND = 3;
/** OFSTRUCT */
const SIZEOF_OFSTRUCT = 136, OF_ERROR = 2, OF_PATHNAME = 8, OFS_MAXPATHNAME = 128;

const SIGNATURE = [0x53, 0x5A, 0x44, 0x44, 0x88, 0xF0, 0x27, 0x33]; // SZDD
const LAST_LETTER = 9; // offset in the header
const HEADER_SIZE = 14, WINDOW_SIZE = 4096, WINDOW_START = WINDOW_SIZE - 16;

/** Contents of a file made by COMPRESS.EXE; other files are returned as they are */
export function expandLz(data: Uint8Array): Uint8Array {
  if (data.length < HEADER_SIZE || SIGNATURE.some((byte, i) => data[i] !== byte)) return data;
  const size = new DataView(data.buffer, data.byteOffset).getUint32(10, true);
  const out = new Uint8Array(size), window = new Uint8Array(WINDOW_SIZE).fill(0x20);
  let at = HEADER_SIZE, to = 0, head = WINDOW_START;
  const put = (byte: number) => { out[to++] = byte; window[head] = byte; head = (head + 1) % WINDOW_SIZE; };
  while (at < data.length && to < size) {
    const flags = data[at++];
    for (let bit = 0; bit < 8 && at < data.length && to < size; bit++) {
      if (flags & (1 << bit)) { put(data[at++]); continue; }
      const low = data[at++], high = data[at++], from = low | ((high & 0xF0) << 4);
      for (let i = 0; i < (high & 0xF) + 3 && to < size; i++) put(window[(from + i) % WINDOW_SIZE]);
    }
  }
  return out;
}

/** The name a file had before it was compressed: COMPRESS.EXE keeps the letter it replaced with "_" */
export function expandedName(emu: Emulator, name: string, finish: (original: string) => number): number | undefined {
  const path = emu.resolvePath(name), file = emu.fs.findFile(path, emu.additionalFiles);
  if (!file) return finish(name);
  const complete = emu.suspendCall();
  emu.fs.fetchFileData(file, emu.additionalFiles, path).catch(() => null).then(buffer => complete(() => {
    const data = new Uint8Array(buffer ?? new ArrayBuffer(0));
    const compressed = data.length >= HEADER_SIZE && SIGNATURE.every((byte, i) => data[i] === byte);
    const letter = compressed && data[LAST_LETTER] ? String.fromCharCode(data[LAST_LETTER]) : '';
    return finish(letter ? name.replace(/_$/, letter) : name);
  }));
  return undefined;
}

export function registerLz32(emu: Emulator): void {
  const lz32 = emu.registerDll('LZ32.DLL'), { memory } = emu;
  const fileOf = (handle: number) => (emu.handles.getType(handle) === 'file' ? emu.handles.get<OpenFile>(handle) : null);

  // LZOpenFile(name, OFSTRUCT, style)
  const openFile = (wide: boolean) => (): number | undefined => {
    const name = wide ? memory.readUTF16String(emu.readArg(0)) : memory.readCString(emu.readArg(0));
    const info = emu.readArg(1), style = emu.readArg(2), path = emu.resolvePath(name), upper = path.toUpperCase();
    const finish = (error: number, handle: number) => {
      if (info) memory.writeU16(info + OF_ERROR, error);
      if (error) emu.lastError = error;
      return error ? LZERROR_BADINHANDLE : handle;
    };
    if (info) {
      memory.writeU8(info, SIZEOF_OFSTRUCT);
      memory.writeCString(info + OF_PATHNAME, path.slice(0, OFS_MAXPATHNAME - 1));
    }
    if (style & OF_CREATE) {
      if (!storedPath(upper).startsWith('D:\\') && !isMemoryPath(upper)) return finish(ERROR_PATH_NOT_FOUND, 0);
      emu.fs.createEmptyFile(path);
      return finish(0, emu.handles.alloc('file', { path: upper, access: GENERIC_READ | GENERIC_WRITE, pos: 0, data: new Uint8Array(0), size: 0, modified: true } satisfies OpenFile));
    }
    const file = emu.fs.findFile(path, emu.additionalFiles);
    if (!file) return finish(ERROR_FILE_NOT_FOUND, 0);
    if (style & OF_EXIST) return finish(0, 1);
    const complete = emu.suspendCall();
    emu.fs.fetchFileData(file, emu.additionalFiles, path).catch(() => null).then(buffer => complete(() => {
      if (!buffer) return finish(ERROR_FILE_NOT_FOUND, 0);
      const writable = style & (OF_WRITE | OF_READWRITE), raw = new Uint8Array(buffer), data = writable ? raw : expandLz(raw);
      const access = writable ? GENERIC_READ | GENERIC_WRITE : GENERIC_READ;
      return finish(0, emu.handles.alloc('file', { path: upper, access, pos: 0, data, size: data.length, modified: false } satisfies OpenFile));
    }));
    return undefined;
  };
  lz32.register('LZOpenFileA', 3, openFile(false));
  lz32.register('LZOpenFileW', 3, openFile(true));

  // LZCopy(source, destination); returns the bytes written
  const copy = () => {
    const source = fileOf(emu.readArg(0)), target = fileOf(emu.readArg(1));
    if (!source?.data) return LZERROR_BADINHANDLE;
    if (!target) return LZERROR_BADOUTHANDLE;
    const all = expandLz(source.data.subarray(0, source.size)), chunk = all.subarray(source.pos);
    const end = target.pos + chunk.length, merged = new Uint8Array(Math.max(end, target.size));
    if (target.data) merged.set(target.data.subarray(0, target.size));
    merged.set(chunk, target.pos);
    Object.assign(target, { data: merged, size: merged.length, pos: end, modified: true });
    source.pos = source.size;
    return chunk.length;
  };
  lz32.register('LZCopy', 2, copy);
  lz32.register('CopyLZFile', 2, copy);

  lz32.register('LZInit', 1, () => {
    const file = fileOf(emu.readArg(0));
    if (!file?.data) return LZERROR_BADINHANDLE;
    const data = expandLz(file.data.subarray(0, file.size));
    if (data.length === file.size) return emu.readArg(0);
    return emu.handles.alloc('file', { ...file, data, size: data.length, pos: 0, modified: false } satisfies OpenFile);
  });
  lz32.register('LZRead', 3, () => {
    const file = fileOf(emu.readArg(0));
    if (!file?.data) return LZERROR_BADINHANDLE;
    const chunk = file.data.slice(file.pos, Math.min(file.size, file.pos + emu.readArg(2)));
    memory.copyFrom(emu.readArg(1), chunk);
    file.pos += chunk.length;
    return chunk.length;
  });
  lz32.register('LZSeek', 3, () => {
    const file = fileOf(emu.readArg(0)), origin = emu.readArg(2);
    if (!file) return LZERROR_BADINHANDLE;
    file.pos = Math.max(0, (origin === 1 ? file.pos : origin === 2 ? file.size : 0) + (emu.readArg(1) | 0));
    return file.pos;
  });
  const closeHandle = emu.apiDefs.get('KERNEL32.DLL:CloseHandle')?.handler;
  lz32.register('LZClose', 1, () => closeHandle?.(emu) ?? 0);
  lz32.register('LZStart', 0, () => 1);
  lz32.register('LZDone', 0, () => 0);
}
