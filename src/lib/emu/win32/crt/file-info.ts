import type { Emulator } from '../../emulator';
import type { DirEntry } from '../../file-manager';
import { FILE_ATTRIBUTE_ARCHIVE, FILE_ATTRIBUTE_DIRECTORY } from '../types';

const S_IFDIR = 0x4000, S_IFREG = 0x8000, S_IREAD = 0x100, S_IWRITE = 0x80, S_IEXEC = 0x40;
const ENOENT = 2, EINVAL = 22, MAX_PATH = 260, SIZEOF_STAT = 36;
/** Files have no dates of their own here; this is what the Win32 functions report, too: 2000-01-01 */
const FILE_TIME = 946684800;

export const fileMode = (path: string, folder: boolean): number =>
  (folder ? S_IFDIR | S_IEXEC : S_IFREG | (/\.(exe|com|bat|cmd)$/i.test(path) ? S_IEXEC : 0)) | S_IREAD | S_IWRITE;

/** struct _stat: device, inode, mode, links, uid, gid, device, size, times of access, change and creation */
export function writeStat(emu: Emulator, at: number, path: string, size: number, mode: number): void {
  const { memory } = emu, drive = Math.max(0, path.toUpperCase().charCodeAt(0) - 0x41);
  for (let i = 0; i < SIZEOF_STAT; i += 4) memory.writeU32(at + i, 0);
  memory.writeU32(at, drive);
  memory.writeU16(at + 6, mode);
  memory.writeU16(at + 8, 1);
  memory.writeU32(at + 16, drive);
  memory.writeU32(at + 20, size);
  for (const time of [24, 28, 32]) memory.writeU32(at + time, FILE_TIME);
}

/** Functions of the C runtime for file names and folders */
export function registerCrtFileInfo(emu: Emulator, setErrno: (value: number) => void): void {
  const crt = emu.registerDll('MSVCRT.DLL'), { memory, fs } = emu;
  const fail = (error: number): number => { setErrno(error); return -1; };
  const kernel = (name: string, args: number[]) =>
    emu.tailCall(emu._kernelGetProcThunk!('KERNEL32.DLL', name), args, ok => (ok ? 0 : fail(ENOENT)));

  const searches = new Map<number, DirEntry[]>();
  let nextSearch = 1;

  for (const wide of [false, true]) {
    const prefix = wide ? '_w' : '_', suffix = wide ? 'W' : 'A';
    const text = (at: number) => (wide ? memory.readUTF16String(at) : memory.readCString(at));
    const write = (at: number, value: string) => { if (wide) memory.writeUTF16String(at, value); else memory.writeCString(at, value); };
    /** The entry of a file or folder */
    const find = (path: string): DirEntry | null => {
      const resolved = emu.resolvePath(path).replace(/(.)\\$/, '$1');
      if (/^[A-Z]:$/i.test(resolved)) return { name: resolved, size: 0, isDir: true };
      return fs.getVirtualDirListing(resolved, emu.additionalFiles)[0] ?? null;
    };

    // struct _finddata_t: attributes, times of creation, access and change, size, name
    const writeFound = (at: number, entry: DirEntry) => {
      memory.writeU32(at, entry.isDir ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_ARCHIVE);
      for (const time of [4, 8, 12]) memory.writeU32(at + time, FILE_TIME);
      memory.writeU32(at + 16, entry.size);
      write(at + 20, entry.name.replace(/\/$/, '').slice(0, MAX_PATH - 1));
    };
    crt.register(`${prefix}findfirst`, 0, () => {
      const found = [...fs.getVirtualDirListing(emu.resolvePath(text(emu.readArg(0))), emu.additionalFiles)];
      const first = found.shift();
      if (!first) return fail(ENOENT);
      writeFound(emu.readArg(1), first);
      searches.set(nextSearch, found);
      return nextSearch++;
    });
    crt.register(`${prefix}findnext`, 0, () => {
      const next = searches.get(emu.readArg(0))?.shift();
      if (!next) return fail(ENOENT);
      writeFound(emu.readArg(1), next);
      return 0;
    });

    crt.register(`${prefix}stat`, 0, () => {
      const path = text(emu.readArg(0)), entry = /[*?]/.test(path) ? null : find(path);
      if (!entry) return fail(ENOENT);
      writeStat(emu, emu.readArg(1), emu.resolvePath(path), entry.size, fileMode(path, entry.isDir));
      return 0;
    });
    crt.register(`${prefix}access`, 0, () => (find(text(emu.readArg(0))) ? 0 : fail(ENOENT)));
    crt.register(`${prefix}chmod`, 0, () => (find(text(emu.readArg(0))) ? 0 : fail(ENOENT)));
    crt.register(`${prefix}mkdir`, 0, () => kernel(`CreateDirectory${suffix}`, [emu.readArg(0), 0]));
    crt.register(`${prefix}rmdir`, 0, () => kernel(`RemoveDirectory${suffix}`, [emu.readArg(0)]));
    crt.register(`${prefix}chdir`, 0, () => kernel(`SetCurrentDirectory${suffix}`, [emu.readArg(0)]));
    crt.register(`${prefix}unlink`, 0, () => kernel(`DeleteFile${suffix}`, [emu.readArg(0)]));
    crt.register(wide ? '_wremove' : 'remove', 0, () => kernel(`DeleteFile${suffix}`, [emu.readArg(0)]));
    crt.register(wide ? '_wrename' : 'rename', 0, () => kernel(`MoveFile${suffix}`, [emu.readArg(0), emu.readArg(1)]));

    /** Give out a path: into a buffer of `size` characters, or a new one if there is none */
    const answer = (to: number, size: number, path: string): number => {
      if (to && path.length + 1 > size) return 0;
      const at = to || emu.allocHeap(Math.max(size, path.length + 1) * 2);
      write(at, path);
      return at;
    };
    crt.register(`${prefix}getcwd`, 0, () => answer(emu.readArg(0), emu.readArg(1), emu.resolvePath('.')));
    crt.register(`${prefix}getdcwd`, 0, () => {
      const drive = emu.readArg(0);
      return answer(emu.readArg(1), emu.readArg(2), emu.resolvePath(drive ? `${String.fromCharCode(0x40 + drive)}:.` : '.'));
    });
    crt.register(`${prefix}fullpath`, 0, () => answer(emu.readArg(0), emu.readArg(2), emu.resolvePath(text(emu.readArg(1)))));
    crt.register(`${prefix}splitpath`, 0, () => { // (path, drive, folder, name, extension)
      const [, ...parts] = /^([^:\\/]:)?(.*[\\/])?(.*?)(\.[^.]*)?$/s.exec(text(emu.readArg(0)))!;
      parts.forEach((part, i) => { const to = emu.readArg(i + 1); if (to) write(to, part ?? ''); });
      return 0;
    });
    crt.register(`${prefix}makepath`, 0, () => { // (path, drive, folder, name, extension)
      const [drive, folder, name, extension] = [1, 2, 3, 4].map(i => (emu.readArg(i) ? text(emu.readArg(i)) : ''));
      write(emu.readArg(0), (drive && `${drive[0]}:`) + folder + (folder && !/[\\/]$/.test(folder) ? '\\' : '')
        + name + (extension && !extension.startsWith('.') ? '.' : '') + extension);
      return 0;
    });
  }
  crt.register('_findclose', 0, () => (searches.delete(emu.readArg(0)) ? 0 : fail(EINVAL)));

  crt.register('_getdrive', 0, () => emu.resolvePath('.').toUpperCase().charCodeAt(0) - 0x40);
  crt.register('_chdrive', 0, () => {
    const root = emu.allocHeap(4);
    memory.writeCString(root, `${String.fromCharCode(0x40 + emu.readArg(0))}:`);
    return kernel('SetCurrentDirectoryA', [root]);
  });

  const nameBuffer = emu.allocHeap(16);
  let names = 0;
  crt.register('tmpnam', 0, () => {
    const to = emu.readArg(0) || nameBuffer;
    let name: string;
    do name = `\\s${(names++).toString(32)}.`; while (fs.findFile(emu.resolvePath(name), emu.additionalFiles));
    memory.writeCString(to, name);
    return to;
  });
}
