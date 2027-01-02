import type { Emulator } from '../../emulator';
import { decodeMBCS, encodeMBCS } from '../../memory';
import type { OpenFile } from '../../file-manager';
import { formatString, scanString, stackArgReader, vaListArgReader } from '../../format';
import { CREATE_ALWAYS, CREATE_NEW, GENERIC_READ, GENERIC_WRITE, OPEN_ALWAYS, OPEN_EXISTING, TRUNCATE_EXISTING } from '../types';
import { fileMode, writeStat } from './file-info';

const O_WRONLY = 0x0001, O_RDWR = 0x0002, O_APPEND = 0x0008, O_CREAT = 0x0100, O_TRUNC = 0x0200, O_EXCL = 0x0400;
const O_TEXT = 0x4000, O_BINARY = 0x8000;
const SEEK_CUR = 1, SEEK_END = 2, EOF = -1;
const ENOENT = 2, EBADF = 9;
const STDIN = 0, STDOUT = 1, STDERR = 2;
const FILE_SHARE_READ_WRITE = 3, FILE_ATTRIBUTE_NORMAL = 0x80;
const CR = 0x0D, LF = 0x0A, CTRL_Z = 0x1A;

// FILE: _ptr, _cnt, _base, _flag, _file, _charbuf, _bufsiz, _tmpfname. Its macros see an empty buffer, and call _filbuf or _flsbuf
const SIZEOF_FILE = 32, FILE_CNT = 4, FILE_FLAG = 12, FILE_FD = 16;
const _IOREAD = 0x01, _IOWRT = 0x02, _IOEOF = 0x10, _IOERR = 0x20, _IORW = 0x80;
const STD_HANDLES = [0xFFFFFFF6, 0xFFFFFFF5, 0xFFFFFFF4];
/** So much is written at once */
const BUFFER_SIZE = 4096;

interface Descriptor { handle: number; text: boolean; append: boolean }
interface Stream { at: number; fd: number; pushedBack: number[]; pending: number[] }

export interface CrtFileOptions {
  setErrno: (value: number) => void;
  /** Whether files are opened as text when the program does not say */
  textByDefault: () => boolean;
  /** Let the user type a line */
  readStdinLine: (onLine: (line: string) => number) => undefined;
}

/** File functions of the C runtime: descriptors and streams on top of Win32 file handles */
export function registerCrtFiles(emu: Emulator, { setErrno, textByDefault, readStdinLine }: CrtFileOptions): void {
  const crt = emu.registerDll('MSVCRT.DLL'), { memory } = emu;
  const iob = emu.allocHeap(3 * SIZEOF_FILE), scratch = emu.allocHeap(8);
  const descriptors = new Map<number, Descriptor>(STD_HANDLES.map((handle, fd) => [fd, { handle, text: true, append: false }]));
  const streams = new Map<number, Stream>();
  let typed: number[] = [];
  emu.crtData.set('_iob', iob);

  const kernel = (name: string, args: number[], after: (result: number) => number | undefined) =>
    emu.tailCall(emu._kernelGetProcThunk!('KERNEL32.DLL', name), args, after);
  const fail = (error: number, result = EOF): number => { setErrno(error); return result; };
  const fileOf = (fd: number): OpenFile | null => {
    const handle = descriptors.get(fd)?.handle ?? 0;
    return emu.handles.getType(handle) === 'file' ? emu.handles.get<OpenFile>(handle) ?? null : null;
  };
  const text = (at: number, wide = false) => (wide ? memory.readUTF16String(at) : memory.readCString(at));

  function newDescriptor(handle: number, text = false, append = false): number {
    let fd = 3;
    while (descriptors.has(fd)) fd++;
    descriptors.set(fd, { handle, text, append });
    return fd;
  }

  /** Continue once the contents of a file are there */
  function whenLoaded(fd: number, then: () => number | undefined): number | undefined {
    const file = fileOf(fd);
    if (!file || file.data) return then();
    return kernel('ReadFile', [descriptors.get(fd)!.handle, scratch, 0, scratch + 4, 0], then);
  }

  function open(path: string, flags: number, then: (fd: number) => number): number | undefined {
    const access = flags & O_RDWR ? GENERIC_READ | GENERIC_WRITE : flags & O_WRONLY ? GENERIC_WRITE : GENERIC_READ;
    const create = flags & O_CREAT
      ? flags & O_EXCL ? CREATE_NEW : flags & O_TRUNC ? CREATE_ALWAYS : OPEN_ALWAYS
      : flags & O_TRUNC ? TRUNCATE_EXISTING : OPEN_EXISTING;
    const name = emu.allocHeap(path.length * 2 + 2);
    memory.writeUTF16String(name, path);
    return kernel('CreateFileW', [name, access >>> 0, FILE_SHARE_READ_WRITE, 0, create, FILE_ATTRIBUTE_NORMAL, 0], handle => {
      emu.heapAllocSizes.delete(name);
      if (handle >>> 0 === 0xFFFFFFFF) return then(fail(ENOENT));
      const asText = flags & O_BINARY ? false : flags & O_TEXT ? true : textByDefault();
      return then(newDescriptor(handle, asText, !!(flags & O_APPEND)));
    });
  }

  /** The next bytes of a file as the program sees them; null for a descriptor that cannot be read */
  function take(fd: number, count: number): number[] | null {
    if (fd === STDIN) return typed.splice(0, count);
    const file = fileOf(fd), bytes: number[] = [];
    if (!file) return null;
    const data = file.data ?? new Uint8Array(0), asText = descriptors.get(fd)!.text;
    while (bytes.length < count && file.pos < data.length) {
      const byte = data[file.pos];
      if (asText && byte === CTRL_Z) break;
      file.pos++;
      if (!(asText && byte === CR && data[file.pos] === LF)) bytes.push(byte);
    }
    return bytes;
  }

  /** Write bytes at the current position; returns whether that was possible */
  function put(fd: number, bytes: ArrayLike<number>): boolean {
    if (fd === STDOUT || fd === STDERR) {
      if (emu.isConsole) {
        for (let i = 0; i < bytes.length; i++) emu.consoleWriteChar(bytes[i]);
        emu.onConsoleOutput?.();
      }
      return true;
    }
    const file = fileOf(fd), about = descriptors.get(fd);
    if (!file || !about || !(file.access & GENERIC_WRITE)) return false;
    let out = bytes;
    if (about.text) {
      const lines: number[] = [];
      for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] === LF) lines.push(CR);
        lines.push(bytes[i]);
      }
      out = lines;
    }
    const old = file.data ?? new Uint8Array(0);
    if (about.append) file.pos = old.length;
    if (file.pos + out.length > old.length) {
      file.data = new Uint8Array(file.pos + out.length);
      file.data.set(old);
    }
    file.data!.set(out, file.pos);
    file.pos += out.length;
    file.size = file.data!.length;
    file.modified = true;
    return true;
  }

  function seek(fd: number, offset: number, origin: number): number {
    const file = fileOf(fd);
    if (!file) return fail(EBADF);
    const to = offset + (origin === SEEK_CUR ? file.pos : origin === SEEK_END ? file.size : 0);
    return to < 0 ? EOF : file.pos = to;
  }

  function close(fd: number): number | undefined {
    const about = descriptors.get(fd);
    if (!about) return fail(EBADF);
    descriptors.delete(fd);
    if (fd <= STDERR || [...descriptors.values()].some(other => other.handle === about.handle)) return 0;
    return kernel('CloseHandle', [about.handle], () => 0);
  }

  const bytesAt = (at: number, count: number): Uint8Array => {
    const bytes = new Uint8Array(count);
    for (let i = 0; i < count; i++) bytes[i] = memory.readU8(at + i);
    return bytes;
  };
  const store = (at: number, bytes: ArrayLike<number>) => { for (let i = 0; i < bytes.length; i++) memory.writeU8(at + i, bytes[i]); };
  /** Continue when something has been typed, if the program reads from the keyboard */
  function whenTyped(fd: number, then: () => number | undefined): number | undefined {
    if (fd !== STDIN || typed.length) return whenLoaded(fd, then);
    return readStdinLine(line => {
      typed = [...line.replace(/[\r\n]+$/, ''), '\n'].map(c => c.charCodeAt(0) & 0xFF);
      return then() ?? 0;
    });
  }

  // --- descriptors ---
  for (const wide of [false, true]) {
    const prefix = wide ? '_w' : '_';
    crt.register(`${prefix}open`, 0, () => open(text(emu.readArg(0), wide), emu.readArg(1), fd => fd));
    crt.register(`${prefix}sopen`, 0, () => open(text(emu.readArg(0), wide), emu.readArg(1), fd => fd));
    crt.register(`${prefix}creat`, 0, () => open(text(emu.readArg(0), wide), O_CREAT | O_TRUNC | O_RDWR, fd => fd));
  }
  crt.register('_open_osfhandle', 0, () => {
    const handle = emu.readArg(0), flags = emu.readArg(1);
    for (const [fd, about] of descriptors) if (about.handle >>> 0 === handle >>> 0) return fd;
    return newDescriptor(handle, !!(flags & O_TEXT), !!(flags & O_APPEND));
  });
  crt.register('_get_osfhandle', 0, () => descriptors.get(emu.readArg(0))?.handle ?? fail(EBADF));
  crt.register('_close', 0, () => close(emu.readArg(0)));
  crt.register('_dup', 0, () => {
    const about = descriptors.get(emu.readArg(0));
    return about ? newDescriptor(about.handle, about.text, about.append) : fail(EBADF);
  });
  crt.register('_dup2', 0, () => {
    const about = descriptors.get(emu.readArg(0));
    if (!about) return fail(EBADF);
    descriptors.set(emu.readArg(1), { ...about });
    return 0;
  });
  crt.register('_setmode', 0, () => {
    const about = descriptors.get(emu.readArg(0)), mode = emu.readArg(1);
    if (!about) return fail(EBADF);
    const before = about.text ? O_TEXT : O_BINARY;
    about.text = mode === O_TEXT;
    return before;
  });
  crt.register('_read', 0, () => {
    const [fd, to, count] = [0, 1, 2].map(i => emu.readArg(i));
    return whenTyped(fd, () => {
      const bytes = take(fd, count);
      if (!bytes) return fail(EBADF);
      store(to, bytes);
      return bytes.length;
    });
  });
  crt.register('_write', 0, () => {
    const [fd, from, count] = [0, 1, 2].map(i => emu.readArg(i));
    return whenLoaded(fd, () => (put(fd, bytesAt(from, count)) ? count : fail(EBADF)));
  });
  crt.register('_lseek', 0, () => seek(emu.readArg(0), emu.readArg(1) | 0, emu.readArg(2)));
  crt.register('_tell', 0, () => fileOf(emu.readArg(0))?.pos ?? fail(EBADF));
  crt.register('_filelength', 0, () => fileOf(emu.readArg(0))?.size ?? fail(EBADF));
  crt.register('_eof', 0, () => {
    const file = fileOf(emu.readArg(0));
    return file ? Number(file.pos >= file.size) : fail(EBADF);
  });
  crt.register('_commit', 0, () => {
    const file = fileOf(emu.readArg(0));
    return file ? kernel('FlushFileBuffers', [descriptors.get(emu.readArg(0))!.handle], () => 0) : fail(EBADF);
  });
  crt.register('_locking', 0, () => 0);
  crt.register('_isatty', 0, () => (emu.isConsole && emu.readArg(0) <= STDERR && descriptors.has(emu.readArg(0)) ? 0x40 : 0));
  crt.register('_chsize', 0, () => {
    const fd = emu.readArg(0), size = emu.readArg(1);
    return whenLoaded(fd, () => {
      const file = fileOf(fd);
      if (!file) return fail(EBADF);
      const data = new Uint8Array(size);
      data.set((file.data ?? data).subarray(0, size));
      Object.assign(file, { data, size, modified: true });
      return 0;
    });
  });
  crt.register('_fstat', 0, () => {
    const fd = emu.readArg(0), file = fileOf(fd);
    if (!file && fd > STDERR) return fail(EBADF);
    writeStat(emu, emu.readArg(1), file?.path ?? '', file?.size ?? 0, fileMode(file?.path ?? '', false));
    return 0;
  });

  // --- streams ---
  const flags = (stream: Stream): number => memory.readU32(stream.at + FILE_FLAG);
  const setFlag = (stream: Stream, flag: number, on = true) =>
    memory.writeU32(stream.at + FILE_FLAG, on ? flags(stream) | flag : flags(stream) & ~flag);
  function initStream(at: number, fd: number, flag: number): number {
    for (let i = 0; i < SIZEOF_FILE; i += 4) memory.writeU32(at + i, 0);
    memory.writeU32(at + FILE_FLAG, flag);
    memory.writeU32(at + FILE_FD, fd);
    streams.set(at, { at, fd, pushedBack: [], pending: [] });
    return at;
  }
  [_IOREAD, _IOWRT, _IOWRT].forEach((flag, fd) => initStream(iob + fd * SIZEOF_FILE, fd, flag));
  const streamAt = (arg: number): Stream | undefined => streams.get(emu.readArg(arg));

  /** Write what the stream has collected */
  function flush(stream: Stream): number {
    if (!stream.pending.length) return 0;
    const done = put(stream.fd, stream.pending);
    stream.pending = [];
    if (!done) setFlag(stream, _IOERR);
    return done ? 0 : EOF;
  }
  emu.crtFlush = () => { for (const stream of streams.values()) flush(stream); };

  function writeTo(stream: Stream | undefined, bytes: ArrayLike<number>, result: number): number | undefined {
    if (!stream) return EOF;
    memory.writeU32(stream.at + FILE_CNT, 0);
    return whenLoaded(stream.fd, () => {
      for (let i = 0; i < bytes.length; i++) stream.pending.push(bytes[i]);
      return (stream.fd <= STDERR || stream.pending.length >= BUFFER_SIZE) && flush(stream) ? EOF : result;
    });
  }
  /** Take up to `count` bytes, or up to the end of a line */
  function readFrom(stream: Stream | undefined, count: number, line: boolean, then: (bytes: number[]) => number): number | undefined {
    if (!stream) return then([]);
    flush(stream);
    memory.writeU32(stream.at + FILE_CNT, 0);
    const bytes: number[] = [];
    const more = (): number | undefined => {
      while (bytes.length < count) {
        const next = stream.pushedBack.length ? [stream.pushedBack.pop()!] : take(stream.fd, line ? 1 : count - bytes.length);
        if (!next?.length) {
          if (stream.fd === STDIN && !bytes.length) return whenTyped(STDIN, more);
          setFlag(stream, next ? _IOEOF : _IOERR);
          break;
        }
        for (const byte of next) bytes.push(byte);
        if (line && next[0] === LF) break;
      }
      return then(bytes);
    };
    return stream.fd === STDIN ? more() : whenLoaded(stream.fd, more);
  }

  /** What the mode of fopen stands for */
  function modeFlags(mode: string): number {
    const update = mode.includes('+');
    const base = mode.startsWith('r') ? 0 : mode.startsWith('a') ? O_CREAT | O_APPEND : O_CREAT | O_TRUNC;
    const access = update ? O_RDWR : mode.startsWith('r') ? 0 : O_WRONLY;
    return base | access | (mode.includes('b') ? O_BINARY : mode.includes('t') ? O_TEXT : 0);
  }
  const streamFlags = (mode: string): number => (mode.includes('+') ? _IORW : mode.startsWith('r') ? _IOREAD : _IOWRT);
  const openStream = (path: string, mode: string, at = 0) => open(path, modeFlags(mode), fd => (
    fd < 0 ? 0 : initStream(at || emu.allocHeap(SIZEOF_FILE), fd, streamFlags(mode))));

  function closeStream(at: number, then: () => number | undefined): number | undefined {
    const stream = streams.get(at);
    if (!stream) return then();
    flush(stream);
    streams.delete(at);
    const handle = descriptors.get(stream.fd)?.handle ?? 0;
    descriptors.delete(stream.fd);
    return stream.fd <= STDERR || !handle ? then() : kernel('CloseHandle', [handle], then);
  }

  for (const wide of [false, true]) {
    crt.register(wide ? '_wfopen' : 'fopen', 0, () => openStream(text(emu.readArg(0), wide), text(emu.readArg(1), wide)));
    crt.register(wide ? '_wfsopen' : '_fsopen', 0, () => openStream(text(emu.readArg(0), wide), text(emu.readArg(1), wide)));
    crt.register(wide ? '_wfreopen' : 'freopen', 0, () => {
      const path = text(emu.readArg(0), wide), mode = text(emu.readArg(1), wide), at = emu.readArg(2);
      return closeStream(at, () => openStream(path, mode, at));
    });
    crt.register(wide ? '_wfdopen' : '_fdopen', 0, () => {
      const fd = emu.readArg(0), mode = text(emu.readArg(1), wide), about = descriptors.get(fd);
      if (!about) return fail(EBADF, 0);
      if (/[bt]/.test(mode)) about.text = mode.includes('t');
      return initStream(emu.allocHeap(SIZEOF_FILE), fd, streamFlags(mode));
    });
  }
  crt.register('__iob_func', 0, () => iob);
  crt.register('__p__iob', 0, () => iob);
  crt.register('fclose', 0, () => {
    const at = emu.readArg(0);
    if (!streams.has(at)) return EOF;
    return closeStream(at, () => {
      if (at < iob || at >= iob + 3 * SIZEOF_FILE) emu.heapAllocSizes.delete(at);
      return 0;
    });
  });
  crt.register('fread', 0, () => {
    const [to, size, count] = [0, 1, 2].map(i => emu.readArg(i));
    if (!size || !count) return 0;
    return readFrom(streamAt(3), size * count, false, bytes => { store(to, bytes); return Math.floor(bytes.length / size); });
  });
  crt.register('fwrite', 0, () => {
    const [from, size, count] = [0, 1, 2].map(i => emu.readArg(i)), stream = streamAt(3);
    return stream ? writeTo(stream, bytesAt(from, size * count), count) : 0;
  });
  crt.register('fseek', 0, () => {
    const stream = streamAt(0), offset = emu.readArg(1) | 0, origin = emu.readArg(2);
    if (!stream) return EOF;
    flush(stream);
    const ahead = origin === SEEK_CUR ? stream.pushedBack.length : 0;
    stream.pushedBack = [];
    setFlag(stream, _IOEOF, false);
    return seek(stream.fd, offset - ahead, origin) < 0 ? EOF : 0;
  });
  crt.register('rewind', 0, () => {
    const stream = streamAt(0);
    if (!stream) return 0;
    flush(stream);
    stream.pushedBack = [];
    setFlag(stream, _IOEOF | _IOERR, false);
    seek(stream.fd, 0, 0);
    return 0;
  });
  const tell = (stream: Stream | undefined): number => {
    const file = stream && fileOf(stream.fd);
    if (!stream || !file) return EOF;
    flush(stream);
    return file.pos - stream.pushedBack.length;
  };
  crt.register('ftell', 0, () => tell(streamAt(0)));
  crt.register('fgetpos', 0, () => { // (stream, position: 64 bits)
    const at = tell(streamAt(0));
    memory.writeU32(emu.readArg(1), at);
    memory.writeU32(emu.readArg(1) + 4, at < 0 ? 0xFFFFFFFF : 0);
    return at < 0 ? EOF : 0;
  });
  crt.register('fsetpos', 0, () => {
    const stream = streamAt(0);
    if (!stream) return EOF;
    flush(stream);
    stream.pushedBack = [];
    setFlag(stream, _IOEOF, false);
    return seek(stream.fd, memory.readU32(emu.readArg(1)), 0) < 0 ? EOF : 0;
  });
  crt.register('feof', 0, () => { const stream = streamAt(0); return stream ? flags(stream) & _IOEOF : 0; });
  crt.register('ferror', 0, () => { const stream = streamAt(0); return stream ? flags(stream) & _IOERR : 0; });
  crt.register('clearerr', 0, () => { const stream = streamAt(0); if (stream) setFlag(stream, _IOEOF | _IOERR, false); return 0; });
  crt.register('_fileno', 0, () => streamAt(0)?.fd ?? EOF);
  crt.register('fflush', 0, () => {
    const stream = streamAt(0);
    if (stream) return flush(stream);
    emu.crtFlush!();
    return 0;
  });
  crt.register('_flushall', 0, () => { emu.crtFlush!(); return streams.size; });
  crt.register('setvbuf', 0, () => 0);
  crt.register('setbuf', 0, () => 0);
  for (const name of ['fgetc', 'getc', '_filbuf']) crt.register(name, 0, () => readFrom(streamAt(0), 1, false, bytes => bytes[0] ?? EOF));
  crt.register('getchar', 0, () => readFrom(streams.get(iob), 1, false, bytes => bytes[0] ?? EOF));
  for (const name of ['fputc', 'putc', '_flsbuf']) {
    crt.register(name, 0, () => writeTo(streamAt(1), [emu.readArg(0) & 0xFF], emu.readArg(0) & 0xFF));
  }
  crt.register('ungetc', 0, () => {
    const c = emu.readArg(0), stream = streamAt(1);
    if (!stream || c === 0xFFFFFFFF || (c | 0) === EOF) return EOF;
    stream.pushedBack.push(c & 0xFF);
    setFlag(stream, _IOEOF, false);
    return c & 0xFF;
  });
  crt.register('fgets', 0, () => {
    const to = emu.readArg(0), size = emu.readArg(1) | 0;
    return readFrom(streamAt(2), size - 1, true, bytes => {
      if (!bytes.length) return 0;
      store(to, [...bytes, 0]);
      return to;
    });
  });
  crt.register('fputs', 0, () => {
    const from = emu.readArg(0);
    let length = 0;
    while (memory.readU8(from + length)) length++;
    return writeTo(streamAt(1), bytesAt(from, length), 0);
  });
  // The same with Unicode strings; files hold text in the ANSI code page
  crt.register('fgetws', 0, () => {
    const to = emu.readArg(0), size = emu.readArg(1) | 0;
    return readFrom(streamAt(2), size - 1, true, bytes => {
      if (!bytes.length) return 0;
      memory.writeUTF16String(to, decodeMBCS(Uint8Array.from(bytes)));
      return to;
    });
  });
  crt.register('fputws', 0, () => writeTo(streamAt(1), [...encodeMBCS(memory.readUTF16String(emu.readArg(0)))], 0));
  const print = (args: Parameters<typeof formatString>[1]) => {
    const line = formatString(memory.readCString(emu.readArg(1)), args, memory, false);
    const at = emu.allocHeap(line.length * 2 + 1), length = memory.writeCString(at, line);
    const bytes = bytesAt(at, length);
    emu.heapAllocSizes.delete(at);
    return writeTo(streamAt(0), bytes, length);
  };
  crt.register('fprintf', 0, () => print(stackArgReader(i => emu.readArg(i), 2)));
  crt.register('vfprintf', 0, () => print(vaListArgReader(memory, emu.readArg(2))));
  crt.register('fscanf', 0, () => {
    const stream = streamAt(0), format = memory.readCString(emu.readArg(1));
    const args = Array.from({ length: 30 }, (_, i) => emu.readArg(i + 2));
    return readFrom(stream, stream?.fd === STDIN ? BUFFER_SIZE : 0xFFFFFFFF, stream?.fd === STDIN, bytes => {
      let used = 0;
      const input = String.fromCharCode.apply(null, bytes.slice(0, BUFFER_SIZE));
      const count = scanString(input, format, i => args[i], 0, memory, false, position => { used = position; });
      if (stream?.fd !== STDIN) for (let i = bytes.length - 1; i >= used; i--) stream?.pushedBack.push(bytes[i]);
      return count;
    });
  });
}
