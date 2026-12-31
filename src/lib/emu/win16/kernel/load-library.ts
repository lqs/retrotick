import type { Emulator, Win16Module } from '../../emulator';
import { reserveSelectors } from '../../ne-heap';
import { addLibrary, BUILTIN_MODULES, initLibrary, resolveLibraryImports } from '../../ne-libraries';
import { loadNE, type LoadedNE } from '../../ne-loader';
import { libraryHandle } from '../../ne-resources';
import { buildNEThunkTable } from '../../emu-thunks-ne';

// LoadLibrary and GetProcAddress for 16-bit libraries that a program loads while it runs.

const ERROR_NO_MEMORY = 0, ERROR_FILE_NOT_FOUND = 2, ERROR_BAD_FORMAT = 11;
/** Handles of the modules that are implemented here, which must be above 31 */
const BUILTIN_MODULE = 'builtin-module';
const ENTRY_SIZE = 4;
const NE_SIGNATURE = 0x454E, NE_LIBRARY = 0x8000;
const HEADER_POINTER = 0x3C, SIZEOF_NE_HEADER = 0x40, NE_FLAGS = 0x0C, NE_SEGMENT_COUNT = 0x1C;

function libraryHeader(data: ArrayBuffer): { segments: number } | null {
  const view = new DataView(data);
  if (view.byteLength < HEADER_POINTER + 4) return null;
  const at = view.getUint32(HEADER_POINTER, true);
  if (at + SIZEOF_NE_HEADER > view.byteLength || view.getUint16(at, true) !== NE_SIGNATURE) return null;
  return view.getUint16(at + NE_FLAGS, true) & NE_LIBRARY ? { segments: view.getUint16(at + NE_SEGMENT_COUNT, true) } : null;
}

function load(emu: Emulator, name: string, path: string, data: ArrayBuffer): number {
  const header = libraryHeader(data);
  if (!header) return ERROR_BAD_FORMAT;
  const run = reserveSelectors(emu, Math.max(1, header.segments));
  if (!run) return ERROR_NO_MEMORY;
  const ne = emu.ne!;
  const library = loadNE(data, emu.memory, { selectorBase: run.selector, thunkStartAddr: ne.thunkAddrEnd, selectorToBase: ne.selectorToBase });
  ne.thunkAddrEnd = library.thunkAddrEnd;
  ne.libraries.set(name, library);
  addLibrary(emu, library, data, path);
  resolveLibraryImports(emu);
  buildNEThunkTable(emu);
  for (const address of library.apiMap.keys()) emu.thunkPages.add(address >>> 12);
  if (library.entryPoint) {
    const { entryPoint, dataSegSelector, codeSegSelector, heapSize } = library;
    if (!(initLibrary(emu, { name, entryPoint, dataSegSelector, codeSegSelector, heapSize }) & 0xFFFF)) {
      ne.libraries.delete(name);
      return ERROR_NO_MEMORY;
    }
  }
  return libraryHandle(library);
}

const isBuiltin = (emu: Emulator, module: string): boolean => BUILTIN_MODULES.has(module) || [...emu.ordinalNames.keys()].some(key => key.startsWith(`${module}:`));

/** The handle of a module that is implemented here, or 0 */
export function builtinHandle(emu: Emulator, module: string): number {
  const known = emu.handles.findByType<string>(BUILTIN_MODULE).find(([, name]) => name === module)?.[0];
  return known ?? (isBuiltin(emu, module) ? emu.handles.alloc(BUILTIN_MODULE, module) : 0);
}

/** The address of a function that is implemented here. Those that nothing imports get one when they are asked for. */
function builtinAddress(emu: Emulator, module: string, wanted: string): number {
  const ne = emu.ne!, prefix = `${module}:`;
  const ordinal = wanted.startsWith('#') ? Number(wanted.slice(1))
    : Number([...emu.ordinalNames].find(([key, name]) => key.startsWith(prefix) && name.toUpperCase() === wanted)?.[0].slice(prefix.length) ?? 0);
  const name = `ord_${ordinal}`;
  if (!ordinal || !emu.apiDefs.has(prefix + name)) return 0;
  const imported = [...ne.apiMap].find(([, info]) => info.dll === module && info.name === name)?.[0];
  if (imported) return imported;
  const address = ne.thunkAddrEnd;
  ne.thunkAddrEnd += ENTRY_SIZE;
  ne.apiMap.set(address, { dll: module, name, ordinal });
  emu.thunkPages.add(address >>> 12);
  buildNEThunkTable(emu);
  return address;
}

export function registerLoadLibrary(kernel: Win16Module, emu: Emulator): void {
  const libraryOf = (handle: number): LoadedNE | undefined =>
    handle ? [...emu.ne!.libraries.values()].find(library => libraryHandle(library) === handle) : undefined;

  /** The file in the current folder, that of the program or those of Windows */
  const locate = (name: string) => {
    const program = emu.exePath.slice(0, emu.exePath.lastIndexOf('\\') + 1);
    const folders = /[\\/:]/.test(name) ? [''] : ['', program, 'C:\\WINDOWS\\SYSTEM\\', 'C:\\WINDOWS\\'];
    for (const folder of folders) {
      const path = emu.resolvePath(folder + name), file = emu.fs.findFile(path, emu.additionalFiles);
      if (file) return { path, file };
    }
    return null;
  };

  // --- Ordinal 95: LoadLibrary(lpLibFileName) — 4 bytes (str) ---
  kernel.register('LoadLibrary', 4, () => {
    const pointer = emu.readArg16DWord(0);
    const given = pointer ? emu.memory.readCString(emu.resolveFarPtr(pointer)) : '';
    const file = given.slice(Math.max(given.lastIndexOf('\\'), given.lastIndexOf('/'), given.lastIndexOf(':')) + 1);
    const module = file.replace(/\.[^.]*$/, '').toUpperCase();
    if (!module) return ERROR_FILE_NOT_FOUND;
    const known = emu.ne!.libraries.get(module);
    if (known) return libraryHandle(known);
    const builtin = builtinHandle(emu, module);
    if (builtin) return builtin;
    const located = locate(file.includes('.') ? given : given + '.DLL');
    if (!located) {
      console.warn(`[KERNEL16] LoadLibrary("${given}"): not found`);
      return ERROR_FILE_NOT_FOUND;
    }
    const loaded = emu.fs.loadedData(located.file, emu.additionalFiles, located.path);
    if (loaded) return load(emu, module, located.path, loaded.slice().buffer as ArrayBuffer);
    const complete = emu.suspendCall();
    emu.fs.fetchFileData(located.file, emu.additionalFiles, located.path).catch(() => null)
      .then(data => complete(() => (data ? load(emu, module, located.path, data) : ERROR_FILE_NOT_FOUND)));
    return undefined;
  }, 95);

  // --- Ordinal 96: FreeLibrary(hLibModule) — 2 bytes (word) --- libraries stay until the program ends
  kernel.register('FreeLibrary', 2, () => 0, 96);

  // --- Ordinal 50: GetProcAddress(hModule, lpProcName_str) — 6 bytes (word+dword) ---
  kernel.register('GetProcAddress', 6, () => {
    const [handle, wanted] = emu.readPascalArgs16([2, 4]);
    // Without a segment it is an ordinal; "#12" is one too
    const name = wanted >>> 16 ? emu.memory.readCString(emu.resolveFarPtr(wanted)).toUpperCase() : `#${wanted & 0xFFFF}`;
    const library = libraryOf(handle);
    if (library) {
      const entry = library.entryPoints.get(name.startsWith('#') ? Number(name.slice(1)) : library.nameToOrdinal.get(name) ?? 0);
      const segment = entry && library.segments[entry.seg - 1];
      return segment ? ((segment.selector << 16) | entry.offset) >>> 0 : 0;
    }
    const module = emu.handles.getType(handle) === BUILTIN_MODULE ? emu.handles.get<string>(handle)! : '';
    return module ? builtinAddress(emu, module, name) : 0;
  }, 50);
}
