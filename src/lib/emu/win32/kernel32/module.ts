import type { Emulator, LoadedLibrary } from '../../emulator';
import { encodeMBCS } from '../../memory';
import type { FileInfo } from '../../file-manager';

const DLL_PROCESS_ATTACH = 1;

// DLLs that provide built-in window classes and need no real binary
const builtinDlls = new Set(['riched20.dll', 'riched32.dll', 'msftedit.dll']);

function hasRegisteredApis(emu: Emulator, dllName: string): boolean {
  if (builtinDlls.has(dllName.toLowerCase())) return true;
  const prefix = dllName.toUpperCase() + ':';
  for (const key of emu.apiDefs.keys()) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

/** Result of PATH search: either sync data or a pending async fetch. */
interface PathSearchPending {
  pending: true;
  fileInfo: FileInfo;
  fullPath: string;
  dir: string;
}
type PathSearchResult = ArrayBuffer | PathSearchPending | undefined;

/**
 * Search for a DLL in PATH directories via the FileManager.
 * Returns ArrayBuffer (sync), PathSearchPending (needs async fetch), or undefined (not found).
 */
function findDllInPath(emu: Emulator, basename: string): PathSearchResult {
  const pathEnv = emu.envVars.get('PATH') ?? '';
  if (!pathEnv) return undefined;
  const fs = emu.fs;
  const dirs = pathEnv.split(';');
  for (const dir of dirs) {
    if (!dir) continue;
    const sep = dir.endsWith('\\') ? '' : '\\';
    const fullPath = dir + sep + basename;
    const fileInfo = fs.findFile(fullPath, emu.additionalFiles);
    if (!fileInfo) continue;
    // Try to get data synchronously
    if (fileInfo.source === 'additional') {
      const data = emu.additionalFiles.get(fileInfo.name);
      if (data) {
        console.log(`[LoadLibrary] Found "${basename}" in PATH dir ${dir}`);
        return data;
      }
    } else if (fileInfo.source === 'external') {
      const ext = fs.externalFiles.get(fullPath.toUpperCase());
      if (ext) {
        console.log(`[LoadLibrary] Found "${basename}" in PATH dir ${dir}`);
        return ext.data.buffer.slice(ext.data.byteOffset, ext.data.byteOffset + ext.data.byteLength) as ArrayBuffer;
      }
    } else if (fileInfo.source === 'virtual') {
      // Check in-memory cache first
      const dfm = fs as { virtualFileCache?: Map<string, ArrayBuffer> };
      if (dfm.virtualFileCache) {
        const cached = dfm.virtualFileCache.get(fileInfo.name.toUpperCase());
        if (cached) {
          console.log(`[LoadLibrary] Found "${basename}" in PATH dir ${dir} (cached)`);
          return cached;
        }
      }
      // Not cached — return pending so caller can fetch async from IndexedDB
      console.log(`[LoadLibrary] Found "${basename}" in PATH dir ${dir} (async fetch needed)`);
      return { pending: true, fileInfo, fullPath, dir };
    }
  }
  return undefined;
}

/** Make the DllMain calls of a library just loaded; the last one returns from LoadLibrary with its base */
function startLibrary(emu: Emulator, library: LoadedLibrary | null, next = 0): number | undefined {
  const start = library?.starts[next];
  if (!start) return library?.base ?? 0;
  return emu.tailCall(start.entryVA, [start.hModule, DLL_PROCESS_ATTACH, 0], () => startLibrary(emu, library, next + 1));
}

/** Load a DLL and run its DllMain; undefined when its code has to run, or its file has to be fetched, first */
function loadDll(emu: Emulator, rawName: string): number | undefined {
  let basename = rawName.replace(/^.*[\\/]/, '').toLowerCase();
  if (!basename.includes('.')) basename += '.dll';
  const loaded = emu._kernelLoadLibrary!(rawName);
  if (loaded) return startLibrary(emu, loaded);

  const found = findDllInPath(emu, basename);
  if (found && 'pending' in found) {
    let data: ArrayBuffer | null = null;
    const resume = emu.parkThen(() => startLibrary(emu, data && emu._kernelLoadLibrary!(rawName, data)), emu._currentThunkStackBytes);
    if (!resume) return 0;
    emu.fs.fetchFileData(found.fileInfo, emu.additionalFiles, found.fullPath).then(bytes => { data = bytes; resume(); });
    return undefined;
  }
  if (found) return startLibrary(emu, emu._kernelLoadLibrary!(rawName, found));

  // System DLLs implemented by the emulator have no image of their own
  if (hasRegisteredApis(emu, basename)) return emu.pe.imageBase;
  if (!emu.missingDlls.includes(basename)) {
    emu.missingDlls.push(basename);
    console.warn(`[LoadLibrary] Missing DLL: ${basename}`);
    emu.onMissingDll?.(basename);
  }
  return 0;
}

function findExport(emu: Emulator, hModule: number, funcName: string, ordinal: number): number {
  for (const [, m] of emu.loadedDllExports) {
    if (m.base !== hModule) continue;
    for (const fn of m.exports) {
      if (fn.forwardedTo) continue;
      if (ordinal >= 0 && fn.ordinal === ordinal) return m.base + fn.rva;
      if (fn.name === funcName) return m.base + fn.rva;
    }
    break;
  }
  return 0;
}

export function registerModule(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');

  kernel32.register('GetModuleHandleA', 1, () => {
    const namePtr = emu.readArg(0);
    if (namePtr === 0) return emu.pe.imageBase;
    const name = emu.memory.readCString(namePtr).replace(/^.*[\\/]/, '').toLowerCase();
    const mod = emu.loadedModules.get(name);
    return mod ? mod.base : emu.pe.imageBase;
  });

  kernel32.register('GetModuleHandleW', 1, () => {
    const namePtr = emu.readArg(0);
    if (namePtr === 0) return emu.pe.imageBase;
    const name = emu.memory.readUTF16String(namePtr).replace(/^.*[\\/]/, '').toLowerCase();
    const mod = emu.loadedModules.get(name);
    return mod ? mod.base : emu.pe.imageBase;
  });

  /** Files that come with a program are named from the same root as the program itself */
  function dllPath(name: string): string {
    if (/^[A-Za-z]:/.test(name)) return name;
    const folder = emu.exeName.replace(/\//g, '\\').replace(/[^\\]*$/, '');
    const relative = name.toUpperCase().startsWith(folder.toUpperCase()) ? name.slice(folder.length) : name;
    return emu.exePath.replace(/[^\\]*$/, '') + relative;
  }

  function getModuleFileName(hModule: number): string {
    // hModule 0 or matching imageBase = this exe
    if (hModule === 0 || hModule === emu.pe.imageBase) {
      return emu.exePath;
    }
    // Loaded DLL module — find by base address
    for (const [dllName, mod] of emu.loadedModules) {
      if (mod.base === hModule) {
        const path = mod.path?.replace(/\//g, '\\');
        if (path) return dllPath(path);
        return 'C:\\WINDOWS\\SYSTEM32\\' + dllName.toUpperCase();
      }
    }
    return 'C:\\WINDOWS\\SYSTEM32\\UNKNOWN.DLL';
  }

  kernel32.register('GetModuleFileNameA', 3, () => {
    const hModule = emu.readArg(0);
    const buf = emu.readArg(1);
    const size = emu.readArg(2);
    const name = getModuleFileName(hModule);
    if (!buf || size <= 0) return 0;
    const bytes = encodeMBCS(name).subarray(0, size - 1);
    emu.memory.copyFrom(buf, bytes);
    emu.memory.writeU8(buf + bytes.length, 0);
    return bytes.length;
  });

  kernel32.register('GetModuleFileNameW', 3, () => {
    const hModule = emu.readArg(0);
    const buf = emu.readArg(1);
    const size = emu.readArg(2);
    const name = getModuleFileName(hModule);
    if (buf && size > 0) emu.memory.writeUTF16String(buf, name.substring(0, size - 1));
    return name.length;
  });

  kernel32.register('GetProcAddress', 2, () => {
    const hModule = emu.readArg(0);
    const nameOrOrd = emu.readArg(1);

    let funcName: string;
    let ordinal = -1;
    if (nameOrOrd < 0x10000) {
      ordinal = nameOrOrd;
      funcName = `ord_${nameOrOrd}`;
    } else {
      funcName = emu.memory.readCString(nameOrOrd);
    }

    // Check loaded DLL exports first — returns real code address
    const exportAddr = findExport(emu, hModule, funcName, ordinal);
    if (exportAddr) {
      console.log(`[GetProcAddress] ${funcName} → 0x${exportAddr.toString(16)} (DLL code)`);
      return exportAddr;
    }

    // Implemented by the emulator: the module handle narrows the search when it names a real image
    let dllName = '';
    for (const [n, m] of emu.loadedModules) {
      if (m.base === hModule || m.imageBase === hModule) { dllName = n; break; }
    }
    const thunk = emu._kernelGetProcThunk!(dllName, funcName);
    if (thunk) return thunk;

    if (!emu._gpaNotFound) emu._gpaNotFound = new Set();
    if (!emu._gpaNotFound.has(funcName)) {
      emu._gpaNotFound.add(funcName);
      console.log(`[GetProcAddress] Not found: "${funcName}"`);
    }
    return 0;
  });

  kernel32.register('LoadLibraryA', 1, () => {
    const namePtr = emu.readArg(0);
    const name = namePtr ? emu.memory.readCString(namePtr) : '';
    if (!name) return emu.pe.imageBase;
    return loadDll(emu, name);
  });

  kernel32.register('LoadLibraryW', 1, () => {
    const namePtr = emu.readArg(0);
    const name = namePtr ? emu.memory.readUTF16String(namePtr) : '';
    if (!name) return emu.pe.imageBase;
    return loadDll(emu, name);
  });

  kernel32.register('LoadLibraryExA', 3, () => {
    const namePtr = emu.readArg(0);
    const name = namePtr ? emu.memory.readCString(namePtr) : '';
    if (!name) return emu.pe.imageBase;
    return loadDll(emu, name);
  });

  kernel32.register('LoadLibraryExW', 3, () => {
    const namePtr = emu.readArg(0);
    // arg1 = reserved, arg2 = dwFlags
    const name = namePtr ? emu.memory.readUTF16String(namePtr) : '';
    if (!name) return emu.pe.imageBase;
    return loadDll(emu, name);
  });

  kernel32.register('GetModuleHandleExW', 3, () => {
    const dwFlags = emu.readArg(0);
    const namePtr = emu.readArg(1);
    const phModule = emu.readArg(2);
    let hModule: number;
    if (namePtr === 0 || (dwFlags & 4)) {
      // GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS or NULL name
      hModule = emu.pe.imageBase;
    } else {
      const name = emu.memory.readUTF16String(namePtr).replace(/^.*[\\/]/, '').toLowerCase();
      const mod = emu.loadedModules.get(name);
      hModule = mod ? mod.base : emu.pe.imageBase;
    }
    if (phModule) emu.memory.writeU32(phModule, hModule);
    return 1;
  });

  kernel32.register('FreeLibrary', 1, () => 1);

  kernel32.register('InitializeSListHead', 1, () => {
    const listHead = emu.readArg(0);
    if (listHead) {
      emu.memory.writeU32(listHead, 0);
      emu.memory.writeU32(listHead + 4, 0);
    }
    return 0;
  });
}
