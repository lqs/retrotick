import type { Emulator } from '../emulator';
import type { FileInfo, OpenFile } from '../file-manager';
import { closeDosFile, openDosFile } from '../dos/file';

export const HFILE_ERROR = -1;
const OF_WRITE = 0x0001, OF_READWRITE = 0x0002;
const OF_PARSE = 0x0100, OF_DELETE = 0x0200, OF_CREATE = 0x1000, OF_EXIST = 0x4000, OF_REOPEN = 0x8000;
const ERROR_FILE_NOT_FOUND = 2, ERROR_ACCESS_DENIED = 5;
/** OFSTRUCT */
const SIZEOF_OFSTRUCT = 136, OF_FIXED_DISK = 1, OF_ERROR = 2, OF_PATHNAME = 8, OFS_MAXPATHNAME = 128;

interface Located { path: string; file: FileInfo }

/** Look for a file; one named without a folder is also looked for where programs and Windows keep theirs */
function locate(emu: Emulator, name: string, search: boolean): Located | null {
  const folders = search && !/[\\/:]/.test(name)
    ? ['', 'C:\\WINDOWS\\', 'C:\\WINDOWS\\SYSTEM\\', emu.exePath.replace(/[^\\]*$/, ''),
      ...(emu.envVars.get('PATH') ?? '').split(';').filter(Boolean).map(folder => folder.replace(/\\?$/, '\\'))]
    : [''];
  for (const folder of folders) {
    const path = emu.resolvePath(folder + name), file = emu.fs.findFile(path, emu.additionalFiles);
    if (file) return { path, file };
  }
  return null;
}

/** Open a file that was found; `result` turns its handle into what the API returns, once the contents are there */
function openLocated(emu: Emulator, { path, file }: Located, access: number, result: (handle: number) => number): number | undefined {
  const open = (data: Uint8Array | null): number => result(data ? openDosFile(emu, {
    path: path.toUpperCase(), access, pos: 0, data, size: data.length, modified: false,
  }) : HFILE_ERROR);
  const loaded = emu.fs.loadedData(file, emu.additionalFiles, path);
  // Writing must not change the copy that others see before the file is closed
  if (loaded) return open(access & (OF_WRITE | OF_READWRITE) ? loaded.slice() : loaded);
  const complete = emu.suspendCall();
  emu.fs.fetchFileData(file, emu.additionalFiles, path).catch(() => null)
    .then(data => complete(() => open(data && new Uint8Array(data))));
  return undefined;
}

/** _lopen */
export function openFile16(emu: Emulator, name: string, access: number): number | undefined {
  const located = locate(emu, name, false);
  return located ? openLocated(emu, located, access & (OF_WRITE | OF_READWRITE), handle => handle) : HFILE_ERROR;
}

/** _lcreat */
export function createFile16(emu: Emulator, name: string): number {
  const path = emu.resolvePath(name);
  if (!emu.fs.createEmptyFile(path)) return HFILE_ERROR;
  return openDosFile(emu, {
    path: path.toUpperCase(), access: OF_READWRITE, pos: 0, data: new Uint8Array(0), size: 0, modified: true,
  });
}

/** OpenFile and LZOpenFile: (name, OFSTRUCT, style). `expand` may replace the contents of a file opened for reading. */
export function openFileApi(emu: Emulator, expand?: (data: Uint8Array) => Uint8Array): number | undefined {
  const { memory } = emu;
  const [namePtr, infoPtr, style] = emu.readPascalArgs16([4, 4, 2]);
  const info = emu.resolveFarPtr(infoPtr);
  const name = memory.readCString(style & OF_REOPEN ? info + OF_PATHNAME : emu.resolveFarPtr(namePtr));
  const describe = (path: string, error: number) => {
    if (!info) return;
    memory.writeU8(info, SIZEOF_OFSTRUCT);
    memory.writeU8(info + OF_FIXED_DISK, 1);
    memory.writeU16(info + OF_ERROR, error);
    memory.writeAnsi(info + OF_PATHNAME, emu.shortPath(path).toUpperCase(), OFS_MAXPATHNAME);
  };

  const path = emu.resolvePath(name);
  if (style & OF_PARSE) { describe(path, 0); return 0; }
  if (style & OF_CREATE) {
    const handle = createFile16(emu, name);
    describe(path, handle === HFILE_ERROR ? ERROR_ACCESS_DENIED : 0);
    return handle;
  }
  const located = locate(emu, name, true);
  describe(located?.path ?? path, located ? 0 : ERROR_FILE_NOT_FOUND);
  if (!located) return HFILE_ERROR;
  if (style & OF_DELETE) return emu.fs.deleteFile(located.path) ? 1 : HFILE_ERROR;
  const access = style & (OF_WRITE | OF_READWRITE);
  return openLocated(emu, located, access, handle => {
    const file = emu.handles.get<OpenFile>(handle);
    if (!file) { describe(located.path, ERROR_FILE_NOT_FOUND); return HFILE_ERROR; }
    if (expand && !access) { file.data = expand(file.data!); file.size = file.data.length; }
    if (!(style & OF_EXIST)) return handle;
    closeDosFile(emu, handle); // it was only to be seen whether the file is there
    return handle;
  });
}
