import type { Emulator } from '../../emulator';
import { findResourceForModule } from './resource';

const ALLOCATE_BUFFER = 0x100, IGNORE_INSERTS = 0x200, FROM_STRING = 0x400, FROM_HMODULE = 0x800, FROM_SYSTEM = 0x1000, ARGUMENT_ARRAY = 0x2000;
const RT_MESSAGETABLE = 11, MESSAGE_RESOURCE_UNICODE = 1;
const ERROR_MR_MID_NOT_FOUND = 317;

/** Texts of the system errors (winerror.h) that programs show most */
const SYSTEM_MESSAGES: Record<number, string> = {
  0: 'The operation completed successfully.', 1: 'Incorrect function.', 2: 'The system cannot find the file specified.',
  3: 'The system cannot find the path specified.', 4: 'The system cannot open the file.', 5: 'Access is denied.', 6: 'The handle is invalid.',
  8: 'Not enough storage is available to process this command.', 13: 'The data is invalid.', 14: 'Not enough storage is available to complete this operation.',
  15: 'The system cannot find the drive specified.', 18: 'There are no more files.', 19: 'The media is write protected.', 21: 'The device is not ready.',
  32: 'The process cannot access the file because it is being used by another process.', 38: 'Reached the end of the file.', 50: 'The request is not supported.',
  80: 'The file exists.', 87: 'The parameter is incorrect.', 112: 'There is not enough space on the disk.', 120: 'This function is not supported on this system.',
  122: 'The data area passed to a system call is too small.', 123: 'The filename, directory name, or volume label syntax is incorrect.',
  126: 'The specified module could not be found.', 127: 'The specified procedure could not be found.', 145: 'The directory is not empty.',
  183: 'Cannot create a file when that file already exists.', 234: 'More data is available.', 259: 'No more data is available.',
  487: 'Attempt to access invalid address.', 998: 'Invalid access to memory location.', 1155: 'No application is associated with the specified file for this operation.',
  1400: 'Invalid window handle.',
};

function moduleMessage(emu: Emulator, module: number, id: number): string | null {
  const entry = findResourceForModule(emu, module, RT_MESSAGETABLE, 1);
  if (!entry) return null;
  const { memory } = emu, table = (entry.imageBase + entry.dataRva) >>> 0;
  for (let i = 0; i < memory.readU32(table); i++) {
    const block = table + 4 + i * 12, first = memory.readU32(block);
    if (id < first || id > memory.readU32(block + 4)) continue;
    let at = table + memory.readU32(block + 8);
    for (let skip = id - first; skip > 0; skip--) at += memory.readU16(at);
    return memory.readU16(at + 2) & MESSAGE_RESOURCE_UNICODE ? memory.readUTF16String(at + 4) : memory.readCString(at + 4);
  }
  return null;
}

export function registerFormatMessage(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL'), { memory } = emu;

  // FormatMessage(flags, source, id, language, buffer, size, arguments)
  const formatMessage = (wide: boolean) => () => {
    const [flags, source, id, , buffer, size, list] = [0, 1, 2, 3, 4, 5, 6].map(i => emu.readArg(i));
    const read = (address: number, unicode = wide) => (unicode ? memory.readUTF16String(address) : memory.readCString(address));
    let text: string | null = null;
    if (flags & FROM_STRING) text = source ? read(source) : null;
    else {
      if (flags & FROM_HMODULE) text = moduleMessage(emu, source, id);
      if (text === null && flags & FROM_SYSTEM) text = id in SYSTEM_MESSAGES ? SYSTEM_MESSAGES[id] + '\r\n' : null;
    }
    if (text === null) { emu.lastError = ERROR_MR_MID_NOT_FOUND; return 0; }

    if (!(flags & IGNORE_INSERTS)) {
      const base = !list ? 0 : flags & ARGUMENT_ARRAY ? list : memory.readU32(list);
      const end = /(^|[^%])((?:%%)*)%0/.exec(text); // %0 ends the text
      if (end) text = text.slice(0, end.index + end[1].length + end[2].length);
      text = text.replace(/%(?:([1-9]\d?)(?:!([^!]*)!)?|([^]))/g, (match, number: string | undefined, format: string | undefined, char: string | undefined) => {
        if (char !== undefined) return char === 'n' ? '\r\n' : char === 'r' ? '\r' : char === 't' ? '\t' : char;
        if (!base) return match;
        const value = memory.readU32(base + (Number(number) - 1) * 4), kind = format?.slice(-1) ?? 's';
        const width = Number(/^-?0?(\d*)/.exec(format ?? '')?.[1] ?? 0), pad = format?.startsWith('0') ? '0' : ' ';
        let shown: string;
        if (kind === 's') shown = value ? read(value) : '(null)';
        else if (kind === 'S') shown = value ? read(value, !wide) : '(null)';
        else if (kind === 'c') shown = String.fromCharCode(value & 0xFFFF);
        else if (kind === 'x') shown = value.toString(16);
        else if (kind === 'X') shown = value.toString(16).toUpperCase();
        else shown = String(kind === 'u' ? value : value | 0);
        return format?.startsWith('-') ? shown.padEnd(width) : shown.padStart(width, pad);
      });
    }

    const write = (address: number, value: string) => { if (wide) memory.writeUTF16String(address, value); else memory.writeCString(address, value); };
    if (flags & ALLOCATE_BUFFER) {
      const allocated = emu.allocHeap(Math.max(text.length + 1, size) * 2);
      write(allocated, text);
      memory.writeU32(buffer, allocated);
    } else if (buffer && size > 0) {
      text = text.slice(0, size - 1);
      write(buffer, text);
    }
    return text.length;
  };
  kernel32.register('FormatMessageA', 7, formatMessage(false));
  kernel32.register('FormatMessageW', 7, formatMessage(true));
}
