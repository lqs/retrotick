import type { Emulator, Win16Module } from '../../emulator';
import type { OpenFile } from '../../file-manager';
import { HFILE_ERROR, createFile16, openFile16, openFileApi } from '../open-file';

const FILE_CURRENT = 1, FILE_END = 2;
const TEMP_PREFIX_LENGTH = 3;

export function registerKernelFile(kernel: Win16Module, emu: Emulator): void {
  const fs = emu.fs;

  // --- Ordinal 85: _lopen(str word) — 6 bytes (str+word) ---
  kernel.register('_lopen', 6, () => {
    const [name, access] = emu.readPascalArgs16([4, 2]);
    return name ? openFile16(emu, emu.memory.readCString(emu.resolveFarPtr(name)), access) : HFILE_ERROR;
  }, 85);

  // --- Ordinal 83: _lcreat(str word) — 6 bytes ---
  kernel.register('_lcreat', 6, () => {
    const [name] = emu.readPascalArgs16([4, 2]);
    return name ? createFile16(emu, emu.memory.readCString(emu.resolveFarPtr(name))) : HFILE_ERROR;
  }, 83);

  function readFile(hFile: number, lpBuffer: number, count: number): number {
    const file = emu.handles.get<OpenFile>(hFile);
    if (!file) return HFILE_ERROR;
    if (!file.data) return 0;
    const n = Math.max(0, Math.min(count, file.size - file.pos));
    emu.memory.copyFrom(emu.resolveFarPtr(lpBuffer), file.data.subarray(file.pos, file.pos + n));
    file.pos += n;
    return n;
  }

  function writeFile(hFile: number, lpBuffer: number, count: number): number {
    const file = emu.handles.get<OpenFile>(hFile);
    if (!file) return HFILE_ERROR;
    // Writing zero bytes truncates (or extends) the file to the current position
    const endPos = file.pos + count;
    if (!file.data || endPos > file.data.length) {
      const newBuf = new Uint8Array(Math.max(endPos, (file.data?.length || 0) * 2));
      if (file.data) newBuf.set(file.data);
      file.data = newBuf;
    }
    const buf = emu.resolveFarPtr(lpBuffer);
    for (let i = 0; i < count; i++) file.data[file.pos + i] = emu.memory.readU8(buf + i);
    if (count === 0 || endPos > file.size) file.size = endPos;
    file.pos = endPos;
    file.modified = true;
    return count;
  }

  // --- Ordinal 82: _lread(hFile, lpBuffer, wBytes) — 8 bytes (word+segptr+word) ---
  kernel.register('_lread', 8, () => {
    const [hFile, lpBuffer, wBytes] = emu.readPascalArgs16([2, 4, 2]);
    return readFile(hFile, lpBuffer, wBytes);
  }, 82);

  // --- Ordinal 86: _lwrite(hFile, lpBuffer, wBytes) — 8 bytes (word+ptr+word) ---
  kernel.register('_lwrite', 8, () => {
    const [hFile, lpBuffer, wBytes] = emu.readPascalArgs16([2, 4, 2]);
    return writeFile(hFile, lpBuffer, wBytes);
  }, 86);

  // --- Ordinal 349: _hread(hFile, hpBuffer, lBytes) — 10 bytes (word+segptr+long) ---
  kernel.register('_hread', 10, () => {
    const [hFile, lpBuffer, lBytes] = emu.readPascalArgs16([2, 4, 4]);
    return readFile(hFile, lpBuffer, lBytes);
  }, 349);

  // --- Ordinal 350: _hwrite(hFile, hpBuffer, lBytes) — 10 bytes (word+ptr+long) ---
  kernel.register('_hwrite', 10, () => {
    const [hFile, lpBuffer, lBytes] = emu.readPascalArgs16([2, 4, 4]);
    return writeFile(hFile, lpBuffer, lBytes);
  }, 350);

  // --- Ordinal 81: _lclose(hFile) — 2 bytes (word) ---
  kernel.register('_lclose', 2, () => {
    const hFile = emu.readArg16(0);
    const file = emu.handles.get<OpenFile>(hFile);
    if (file) fs.persistOnClose(file);
    emu.handles.free(hFile);
    return 0;
  }, 81);

  // --- Ordinal 84: _llseek(word long word) — 8 bytes (word+long+word) ---
  kernel.register('_llseek', 8, () => {
    const [hFile, lOffset, iOrigin] = emu.readPascalArgs16([2, 4, 2]);
    const file = emu.handles.get<OpenFile>(hFile);
    if (!file) return HFILE_ERROR;
    file.pos = Math.max(0, (iOrigin === FILE_CURRENT ? file.pos : iOrigin === FILE_END ? file.size : 0) + (lOffset | 0));
    return file.pos;
  }, 84);

  // --- Ordinal 74: OpenFile(lpFileName, lpReOpenBuf, uStyle) — 10 bytes (str+ptr+word) ---
  kernel.register('OpenFile', 10, () => openFileApi(emu), 74);

  // --- Ordinal 97: GetTempFileName(drive, prefix, unique, buffer) — 12 bytes (word+str+word+ptr) ---
  let nextTemp = Date.now() & 0xFFFF;
  kernel.register('GetTempFileName', 12, () => {
    const [, prefix, unique, buffer] = emu.readPascalArgs16([2, 4, 2, 4]);
    const start = `${emu.envVars.get('TEMP')}\\~${prefix ? emu.memory.readCString(emu.resolveFarPtr(prefix)).slice(0, TEMP_PREFIX_LENGTH) : ''}`;
    const nameOf = (n: number) => `${start}${n.toString(16).padStart(4, '0')}.TMP`.toUpperCase();
    let number = unique;
    if (!number) {
      do number = nextTemp = (nextTemp + 1) & 0xFFFF || 1; while (fs.findFile(nameOf(number), emu.additionalFiles));
      fs.createEmptyFile(nameOf(number));
    }
    if (buffer) emu.memory.writeCString(emu.resolveFarPtr(buffer), nameOf(number));
    return number;
  }, 97);

  // --- Ordinal 199: SetHandleCount(word) — 2 bytes ---
  kernel.register('SetHandleCount', 2, () => emu.readArg16(0), 199);
}
