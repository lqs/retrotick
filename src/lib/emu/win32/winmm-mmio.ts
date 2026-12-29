import type { Emulator, Win32Dll } from '../emulator';
import { MMSYSERR_INVALHANDLE, MMSYSERR_INVALPARAM, MMSYSERR_NOERROR } from './winmm-constants';

const MMIO_CREATE = 0x1000, MMIO_WRITE = 0x1, MMIO_READWRITE = 0x2;
const MMIO_FINDCHUNK = 0x10, MMIO_FINDRIFF = 0x20, MMIO_FINDLIST = 0x40;
const MMIO_CREATERIFF = 0x20, MMIO_CREATELIST = 0x40;
const MMIO_DIRTY = 0x10000000;
const MMIOERR_FILENOTFOUND = 257, MMIOERR_CANNOTREAD = 261, MMIOERR_CHUNKNOTFOUND = 265, MMIOERR_UNBUFFERED = 266;
const SEEK_SET = 0, SEEK_CUR = 1;
const FAILED = 0xFFFFFFFF;

const FOURCC_RIFF = 0x46464952, FOURCC_LIST = 0x5453494C;
const FOURCC_DOS = 0x20534F44, FOURCC_MEM = 0x204D454D;
const DEFAULT_BUFFER_SIZE = 8192;
const CHUNK_HEADER = 8, FORM_TYPE = 4;

// MMIOINFO
const INFO_FLAGS = 0, INFO_IOPROC_ID = 4, INFO_ERROR = 12, INFO_BUFFER_SIZE = 20, INFO_BUFFER = 24;
const INFO_NEXT = 28, INFO_END_READ = 32, INFO_END_WRITE = 36, INFO_BUFFER_OFFSET = 40, INFO_DISK_OFFSET = 44, INFO_HANDLE = 68;
const SIZEOF_MMIOINFO = 72;

// MMCKINFO
const CK_ID = 0, CK_SIZE = 4, CK_TYPE = 8, CK_DATA = 12, CK_FLAGS = 16;

interface MmioFile {
  data: Uint8Array;
  pos: number;
  size: number;
  flags: number;
  ioProc: number;
  /** The program's memory that holds a memory file */
  memoryAddress: number;
  /** D:\ or Z:\ path to save to on closing */
  savePath: string;
  /** I/O buffer the program reaches directly, holding the file from bufferOffset */
  buffer: number;
  bufferSize: number;
  bufferOffset: number;
}

export function registerMmio(emu: Emulator, winmm: Win32Dll): void {
  const { memory } = emu;
  const files = new Map<number, MmioFile>();
  let nextHandle = 0x5000;

  const add = (file: Partial<MmioFile>): number => {
    const data = file.data ?? new Uint8Array(0);
    files.set(nextHandle, {
      data, pos: 0, size: data.length, flags: 0, ioProc: FOURCC_DOS, memoryAddress: 0,
      savePath: '', buffer: 0, bufferSize: 0, bufferOffset: 0, ...file,
    });
    return nextHandle++;
  };

  const reserve = (file: MmioFile, size: number): void => {
    if (size <= file.data.length) return;
    const data = new Uint8Array(Math.max(file.data.length * 2, size));
    data.set(file.data.subarray(0, file.size));
    file.data = data;
  };

  const write = (file: MmioFile, bytes: Uint8Array): void => {
    reserve(file, file.pos + bytes.length);
    file.data.set(bytes, file.pos);
    if (file.memoryAddress) memory.copyFrom(file.memoryAddress + file.pos, bytes);
    file.pos += bytes.length;
    file.size = Math.max(file.size, file.pos);
  };

  const u32At = (file: MmioFile, offset: number): number => {
    const d = file.data;
    return (d[offset] | d[offset + 1] << 8 | d[offset + 2] << 16 | d[offset + 3] << 24) >>> 0;
  };
  const u32Bytes = (...values: number[]): Uint8Array => new Uint8Array(new Uint32Array(values).buffer);

  const open = (wide: boolean) => (): number | undefined => { // (fileName, info, flags)
    const nameAddress = emu.readArg(0), info = emu.readArg(1), flags = emu.readArg(2);
    if (!nameAddress) {
      const address = info ? memory.readU32(info + INFO_BUFFER) : 0;
      const size = info ? memory.readU32(info + INFO_BUFFER_SIZE) : 0;
      if (!address) return add({ flags, ioProc: FOURCC_MEM });
      return add({ flags, ioProc: FOURCC_MEM, data: memory.slice(address, size), memoryAddress: address });
    }
    const path = emu.resolvePath(wide ? memory.readUTF16String(nameAddress) : memory.readCString(nameAddress));
    const savePath = flags & (MMIO_WRITE | MMIO_READWRITE) ? path : '';
    if (flags & MMIO_CREATE) return add({ flags, savePath });

    const fail = (error: number): number => {
      if (info) memory.writeU32(info + INFO_ERROR, error);
      return 0;
    };
    const found = emu.fs.findFile(path, emu.additionalFiles);
    if (!found) return fail(MMIOERR_FILENOTFOUND);
    const complete = emu.suspendCall();
    emu.fs.fetchFileData(found, emu.additionalFiles, path).then(
      data => complete(() => data ? add({ flags, savePath, data: new Uint8Array(data.slice(0)) }) : fail(MMIOERR_CANNOTREAD)),
      () => complete(() => fail(MMIOERR_CANNOTREAD)),
    );
    return undefined;
  };
  winmm.register('mmioOpenA', 3, open(false));
  winmm.register('mmioOpenW', 3, open(true));

  winmm.register('mmioClose', 2, () => {
    const file = files.get(emu.readArg(0));
    if (!file) return MMSYSERR_INVALHANDLE;
    files.delete(emu.readArg(0));
    if (file.savePath) {
      emu.fs.persistOnClose({
        path: file.savePath.toUpperCase(), access: 0, pos: 0, data: file.data.slice(0, file.size), size: file.size, modified: true,
      });
    }
    return MMSYSERR_NOERROR;
  });

  winmm.register('mmioRead', 3, () => { // (file, buffer, count)
    const file = files.get(emu.readArg(0));
    if (!file) return FAILED;
    const count = Math.max(0, Math.min(emu.readArg(2), file.size - file.pos));
    memory.copyFrom(emu.readArg(1), file.data.subarray(file.pos, file.pos + count));
    file.pos += count;
    return count;
  });

  winmm.register('mmioWrite', 3, () => { // (file, buffer, count)
    const file = files.get(emu.readArg(0));
    if (!file) return FAILED;
    write(file, memory.slice(emu.readArg(1), emu.readArg(2)));
    return emu.readArg(2);
  });

  winmm.register('mmioSeek', 3, () => { // (file, offset, origin)
    const file = files.get(emu.readArg(0));
    if (!file) return FAILED;
    const offset = emu.readArg(1) | 0, origin = emu.readArg(2);
    const pos = offset + (origin === SEEK_SET ? 0 : origin === SEEK_CUR ? file.pos : file.size);
    if (pos < 0) return FAILED;
    return (file.pos = pos);
  });

  const isForm = (id: number): boolean => id === FOURCC_RIFF || id === FOURCC_LIST;

  const enterChunk = (file: MmioFile, chunk: number): number => {
    const id = u32At(file, file.pos), size = u32At(file, file.pos + 4);
    const form = isForm(id);
    memory.writeU32(chunk + CK_ID, id);
    memory.writeU32(chunk + CK_SIZE, size);
    memory.writeU32(chunk + CK_TYPE, form ? u32At(file, file.pos + CHUNK_HEADER) : 0);
    memory.writeU32(chunk + CK_DATA, file.pos + CHUNK_HEADER);
    memory.writeU32(chunk + CK_FLAGS, 0);
    file.pos += CHUNK_HEADER + (form ? FORM_TYPE : 0);
    return MMSYSERR_NOERROR;
  };

  winmm.register('mmioDescend', 4, () => { // (file, chunk, parent, flags)
    const file = files.get(emu.readArg(0)), chunk = emu.readArg(1), parent = emu.readArg(2), flags = emu.readArg(3);
    if (!file) return MMSYSERR_INVALHANDLE;
    const end = parent ? Math.min(file.size, memory.readU32(parent + CK_DATA) + memory.readU32(parent + CK_SIZE)) : file.size;
    const formId = flags & MMIO_FINDRIFF ? FOURCC_RIFF : flags & MMIO_FINDLIST ? FOURCC_LIST : 0;
    const wanted = memory.readU32(chunk + (formId ? CK_TYPE : CK_ID));
    while (file.pos + CHUNK_HEADER <= end) {
      const id = u32At(file, file.pos);
      if (formId ? id === formId && u32At(file, file.pos + CHUNK_HEADER) === wanted
        : !(flags & MMIO_FINDCHUNK) || id === wanted) return enterChunk(file, chunk);
      const size = u32At(file, file.pos + 4);
      file.pos += CHUNK_HEADER + size + (size & 1);
    }
    return MMIOERR_CHUNKNOTFOUND;
  });

  winmm.register('mmioAscend', 3, () => { // (file, chunk, flags)
    const file = files.get(emu.readArg(0)), chunk = emu.readArg(1);
    if (!file) return MMSYSERR_INVALHANDLE;
    const start = memory.readU32(chunk + CK_DATA);
    if (memory.readU32(chunk + CK_FLAGS) & MMIO_DIRTY) {
      const size = file.pos - start;
      if (size & 1) write(file, new Uint8Array(1));
      const end = file.pos;
      file.pos = start - 4;
      write(file, u32Bytes(size));
      file.pos = end;
      memory.writeU32(chunk + CK_SIZE, size);
      memory.writeU32(chunk + CK_FLAGS, 0);
    } else {
      const size = memory.readU32(chunk + CK_SIZE);
      file.pos = start + size + (size & 1);
    }
    return MMSYSERR_NOERROR;
  });

  winmm.register('mmioCreateChunk', 3, () => { // (file, chunk, flags)
    const file = files.get(emu.readArg(0)), chunk = emu.readArg(1), flags = emu.readArg(2);
    if (!file) return MMSYSERR_INVALHANDLE;
    const formId = flags & MMIO_CREATERIFF ? FOURCC_RIFF : flags & MMIO_CREATELIST ? FOURCC_LIST : 0;
    if (formId) memory.writeU32(chunk + CK_ID, formId);
    memory.writeU32(chunk + CK_DATA, file.pos + CHUNK_HEADER);
    memory.writeU32(chunk + CK_FLAGS, MMIO_DIRTY);
    const header = [memory.readU32(chunk + CK_ID), memory.readU32(chunk + CK_SIZE)];
    if (formId) header.push(memory.readU32(chunk + CK_TYPE));
    write(file, u32Bytes(...header));
    return MMSYSERR_NOERROR;
  });

  /** Take the I/O buffer to the file's position, filled for reading */
  const fillBuffer = (file: MmioFile): void => {
    file.bufferOffset = file.pos;
    const bytes = file.data.subarray(file.pos, Math.min(file.size, file.pos + file.bufferSize));
    memory.copyFrom(file.buffer, bytes);
  };

  winmm.register('mmioGetInfo', 3, () => { // (file, info, flags)
    const handle = emu.readArg(0), info = emu.readArg(1), file = files.get(handle);
    if (!file) return MMSYSERR_INVALHANDLE;
    if (file.memoryAddress) {
      file.buffer = 0;
      file.bufferOffset = 0;
      file.bufferSize = file.size;
    } else {
      if (!file.buffer) file.buffer = emu.allocHeap(file.bufferSize = DEFAULT_BUFFER_SIZE);
      fillBuffer(file);
    }
    writeInfo(file, handle, info);
    return MMSYSERR_NOERROR;
  });

  const writeInfo = (file: MmioFile, handle: number, info: number): void => {
    const start = file.memoryAddress || file.buffer;
    memory.fill(info, SIZEOF_MMIOINFO, 0);
    memory.writeU32(info + INFO_FLAGS, file.flags);
    memory.writeU32(info + INFO_IOPROC_ID, file.ioProc);
    memory.writeU32(info + INFO_BUFFER_SIZE, file.bufferSize);
    memory.writeU32(info + INFO_BUFFER, start);
    memory.writeU32(info + INFO_NEXT, start + file.pos - file.bufferOffset);
    memory.writeU32(info + INFO_END_READ, start + Math.min(file.bufferSize, Math.max(0, file.size - file.bufferOffset)));
    memory.writeU32(info + INFO_END_WRITE, start + file.bufferSize);
    memory.writeU32(info + INFO_BUFFER_OFFSET, file.bufferOffset);
    memory.writeU32(info + INFO_DISK_OFFSET, Math.min(file.size, file.bufferOffset + file.bufferSize));
    memory.writeU32(info + INFO_HANDLE, handle);
  };

  /** Take over what the program did in the I/O buffer */
  const readInfo = (file: MmioFile, info: number): void => {
    const start = file.memoryAddress || file.buffer;
    const used = memory.readU32(info + INFO_NEXT) - start;
    if (memory.readU32(info + INFO_FLAGS) & MMIO_DIRTY && used > 0) {
      file.pos = file.bufferOffset;
      write(file, memory.slice(start, used));
    }
    file.pos = file.bufferOffset + used;
  };

  winmm.register('mmioSetInfo', 3, () => { // (file, info, flags)
    const file = files.get(emu.readArg(0));
    if (!file) return MMSYSERR_INVALHANDLE;
    readInfo(file, emu.readArg(1));
    return MMSYSERR_NOERROR;
  });

  winmm.register('mmioAdvance', 3, () => { // (file, info, flags)
    const handle = emu.readArg(0), info = emu.readArg(1), file = files.get(handle);
    if (!file) return MMSYSERR_INVALHANDLE;
    if (!info) return MMSYSERR_INVALPARAM;
    if (!file.buffer && !file.memoryAddress) return MMIOERR_UNBUFFERED;
    readInfo(file, info);
    if (file.buffer) fillBuffer(file);
    writeInfo(file, handle, info);
    return MMSYSERR_NOERROR;
  });
}
