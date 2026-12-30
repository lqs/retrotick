import type { Emulator } from '../emulator';
import type { OpenFile } from '../file-manager';
import { expandLz, expandedName } from '../win32/lz32';
import { openFileApi } from './open-file';

export function registerWin16Lzexpand(emu: Emulator): void {
  const lz = emu.registerModule16('LZEXPAND');

  const LZERROR_BADINHANDLE = -1;
  const LZERROR_BADOUTHANDLE = -2;

  // Ordinal 1: LZCopy(hfSource, hfDest) — 4 bytes (word+word); returns the bytes written
  // Ordinal 8: CopyLZFile — same, for use between LZStart and LZDone
  const copy = (): number => {
    const [hfSource, hfDest] = emu.readPascalArgs16([2, 2]);
    const src = emu.handles.get<OpenFile>(hfSource);
    const dst = emu.handles.get<OpenFile>(hfDest);
    if (!src?.data) return LZERROR_BADINHANDLE;
    if (!dst) return LZERROR_BADOUTHANDLE;
    const chunk = expandLz(src.data.subarray(0, src.size)).subarray(src.pos);
    const end = dst.pos + chunk.length;
    const merged = new Uint8Array(Math.max(end, dst.size));
    if (dst.data) merged.set(dst.data.subarray(0, dst.size));
    merged.set(chunk, dst.pos);
    dst.data = merged;
    dst.size = merged.length;
    dst.pos = end;
    dst.modified = true;
    src.pos = src.size;
    return chunk.length;
  };
  lz.register('LZCopy', 4, copy, 1);
  lz.register('CopyLZFile', 4, copy, 8);

  // Ordinal 2: LZOpenFile(lpFileName, lpReOpenBuf, wStyle) — 10 bytes (ptr+ptr+word)
  lz.register('LZOpenFile', 10, () => openFileApi(emu, expandLz), 2);

  // Ordinal 10: GetExpandedName(lpszSource, lpszBuffer) — 8 bytes (ptr+ptr)
  lz.register('GetExpandedName', 8, () => {
    const [source, buffer] = emu.readPascalArgs16([4, 4]);
    const name = emu.memory.readCString(emu.resolveFarPtr(source));
    return expandedName(emu, name, original => {
      emu.memory.writeCString(emu.resolveFarPtr(buffer), original);
      return 1;
    });
  }, 10);

  // Ordinal 4: LZSeek(hFile, lOffset, iOrigin) — 8 bytes (word+long+word)
  lz.register('LZSeek', 8, () => {
    const [hFile, lOffset, iOrigin] = emu.readPascalArgs16([2, 4, 2]);
    const file = emu.handles.get<{ pos: number; size: number }>(hFile);
    if (!file) return LZERROR_BADINHANDLE;
    const offset = lOffset | 0;
    if (iOrigin === 0) file.pos = offset;
    else if (iOrigin === 1) file.pos += offset;
    else if (iOrigin === 2) file.pos = file.size + offset;
    if (file.pos < 0) file.pos = 0;
    return file.pos;
  }, 4);

  // Ordinal 5: LZRead(hFile, lpBuffer, cbRead) — 8 bytes (word+ptr+word)
  lz.register('LZRead', 8, () => {
    const [hFile, lpBuffer, cbRead] = emu.readPascalArgs16([2, 4, 2]);
    const file = emu.handles.get<{ pos: number; size: number; data: Uint8Array | null }>(hFile);
    if (!file || !file.data) return LZERROR_BADINHANDLE;
    const buf = emu.resolveFarPtr(lpBuffer);
    const avail = Math.min(cbRead, file.size - file.pos);
    for (let i = 0; i < avail; i++) {
      emu.memory.writeU8(buf + i, file.data[file.pos + i]);
    }
    file.pos += avail;
    return avail;
  }, 5);

  // Ordinal 3: LZInit(hfSrc) — 2 bytes; an uncompressed file keeps its own handle
  lz.register('LZInit', 2, () => {
    const handle = emu.readArg16(0), file = emu.handles.get<OpenFile>(handle);
    if (!file?.data) return LZERROR_BADINHANDLE;
    const data = expandLz(file.data.subarray(0, file.size));
    if (data.length === file.size) return handle;
    return emu.handles.alloc('file', { ...file, data, size: data.length, pos: 0, modified: false } satisfies OpenFile);
  }, 3);

  // Ordinal 6: LZClose(hFile) — 2 bytes
  lz.register('LZClose', 2, () => {
    const handle = emu.readArg16(0), file = emu.handles.get<OpenFile>(handle);
    if (file) emu.fs.persistOnClose(file);
    emu.handles.free(handle);
    return 0;
  }, 6);

  // Ordinal 7: LZStart() / Ordinal 9: LZDone() — 0 bytes
  lz.register('LZStart', 0, () => 1, 7);
  lz.register('LZDone', 0, () => 0, 9);
}
