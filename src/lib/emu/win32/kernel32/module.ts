import { SEM_NOOPENFILEERRORBOX } from '../types';
import type { Emulator, LoadedLibrary } from '../../emulator';
import { builtinModule, builtinModuleName } from './builtin-modules';
import { aliasedDll, isApiSet } from '../import-maps';
import { encodeMBCS } from '../../memory';
import type { FileInfo } from '../../file-manager';
import { scanImportDLLs } from '../../v86/pe-loader';

const DLL_PROCESS_ATTACH = 1;

// DLLs that provide built-in window classes and need no real binary
const builtinDlls = new Set(['riched20.dll', 'riched32.dll', 'msftedit.dll']);

const ERROR_MOD_NOT_FOUND = 126;

function hasRegisteredApis(emu: Emulator, dllName: string): boolean {
  if (builtinDlls.has(dllName.toLowerCase())) return true;
  const prefix = aliasedDll(dllName.toUpperCase()) + ':';
  for (const key of emu.apiDefs.keys()) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

/** Folders in which Windows looks for a DLL: the one named with it, the program's, the current one, PATH */
export function searchFolders(emu: Emulator, folder: string): string[] {
  const path = (emu.envVars.get('PATH') ?? '').split(';');
  const folders = [folder, emu.exePath.replace(/[^\\]*$/, ''), emu.fs.resolvePath('.'), ...path].filter(Boolean);
  return [...new Set(folders.map(f => (f.endsWith('\\') ? f : f + '\\')))];
}

function findDllFile(emu: Emulator, basename: string, folder: string): { file: FileInfo; folder: string } | undefined {
  for (const dir of searchFolders(emu, folder)) {
    const file = emu.fs.findFile(emu.fs.resolvePath(dir + basename), emu.additionalFiles);
    if (file && file.source !== 'system') return { file, folder: dir };
  }
  return undefined;
}

/** Bring a DLL and those it depends on into memory, where the loader finds them */
async function fetchDll(emu: Emulator, basename: string, folder: string): Promise<ArrayBuffer | null> {
  const found = findDllFile(emu, basename, folder);
  if (!found) return null;
  const data = await emu.fs.fetchFileData(found.file, emu.additionalFiles, found.folder + basename);
  if (!data) return null;
  emu.additionalFiles.set(found.file.name, data);
  for (const name of scanImportDLLs(data)) {
    const wanted = name.toLowerCase();
    if (emu.loadedModules.has(wanted) || hasRegisteredApis(emu, wanted) || isInMemory(emu, wanted)) continue;
    await fetchDll(emu, wanted, folder);
  }
  return data;
}

function isInMemory(emu: Emulator, basename: string): boolean {
  return [...emu.additionalFiles.keys()].some(name => name.replace(/.*[/\\]/, '').toLowerCase() === basename);
}

type Loaded = (base: number) => number | undefined;

/** Make the DllMain calls of a library just loaded; after the last one `then` gets its base */
function startLibrary(emu: Emulator, library: LoadedLibrary | null, then: Loaded, next = 0): number | undefined {
  const start = library?.starts[next];
  if (!start) return then(library?.base ?? 0);
  return emu.tailCall(start.entryVA, [start.hModule, DLL_PROCESS_ATTACH, 0], () => {
    emu.startedLibraries.push(start);
    return startLibrary(emu, library, then, next + 1);
  });
}

/**
 * Load a DLL and run its DllMain, as the last step of a handler, whose answer is that of `then`: it gets the base,
 * or 0. Undefined when code has to run, or the file has to be fetched, first
 */
export function loadLibrary(emu: Emulator, rawName: string, whenLoaded: Loaded): number | undefined {
  let basename = rawName.replace(/^.*[\\/]/, '').toLowerCase();
  if (!basename.includes('.')) basename += '.dll';
  const wasThere = emu.loadedModules.has(basename);
  const then = (base: number) => {
    const count = emu.libraryCounts.get(base);
    // What the program was linked to stays for good
    if (base) emu.libraryCounts.set(base, count === undefined && wasThere ? Infinity : (count ?? 0) + 1);
    return whenLoaded(base);
  };
  const loaded = emu._kernelLoadLibrary!(rawName);
  if (loaded) return startLibrary(emu, loaded, then);

  const folder = rawName.includes('\\') || rawName.includes('/') ? emu.fs.resolvePath(rawName).replace(/[^\\]*$/, '') : '';
  if (findDllFile(emu, basename, folder)) {
    let data: ArrayBuffer | null = null;
    const resume = emu.parkThen(() => startLibrary(emu, data && emu._kernelLoadLibrary!(rawName, data), then), emu._currentThunkStackBytes);
    if (!resume) return then(0);
    fetchDll(emu, basename, folder).then(bytes => { data = bytes; resume(); });
    return undefined;
  }

  // System DLLs implemented by the emulator have no image of their own
  if (hasRegisteredApis(emu, basename)) return then(builtinModule(emu, basename));
  // API sets that are not there are a sign of an older Windows, which programs are ready for
  if (!isApiSet(basename)) {
    console.warn(`[LoadLibrary] Missing DLL: ${basename}`);
    // A program that looks in a certain folder tries whether there is a part of its own that may be missing
    if (!folder && !(emu.errorMode & SEM_NOOPENFILEERRORBOX)) emu.librariesNotFound.add(basename);
  }
  return then(0);
}

const loadDll = (emu: Emulator, name: string): number | undefined => loadLibrary(emu, name, base => base);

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

/** A function that the image of a DLL exports; 0 when there is none */
export const exportedFunction = (emu: Emulator, module: number, name: string): number => findExport(emu, module, name, -1);

export function registerModule(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');

  /** Handle of a module that is in memory; those the emulator implements have no image of their own */
  const moduleHandle = (path: string): number => {
    let name = path.replace(/^.*[\\/]/, '').toLowerCase();
    if (!name.includes('.')) name += '.dll';
    const loaded = emu.loadedModules.get(name);
    if (loaded) return loaded.base;
    if (name === emu.exeName.replace(/^.*[\\/]/, '').toLowerCase()) return emu.pe.imageBase;
    if (hasRegisteredApis(emu, name)) return builtinModule(emu, name);
    emu.lastError = ERROR_MOD_NOT_FOUND;
    return 0;
  };
  kernel32.register('GetModuleHandleA', 1, () => (emu.readArg(0) ? moduleHandle(emu.memory.readCString(emu.readArg(0))) : emu.pe.imageBase));
  kernel32.register('GetModuleHandleW', 1, () => (emu.readArg(0) ? moduleHandle(emu.memory.readUTF16String(emu.readArg(0))) : emu.pe.imageBase));

  /** Files that come with a program are named from the same root as the program itself */
  function dllPath(name: string): string {
    if (/^[A-Za-z]:/.test(name)) return name;
    const folder = emu.exeName.replace(/\//g, '\\').replace(/[^\\]*$/, '');
    const relative = name.toUpperCase().startsWith(folder.toUpperCase()) ? name.slice(folder.length) : name;
    return emu.exePath.replace(/[^\\]*$/, '') + relative;
  }

  function getModuleFileName(hModule: number): string {
    const builtin = builtinModuleName(emu, hModule);
    if (builtin) return `C:\\WINDOWS\\SYSTEM32\\${builtin.toUpperCase()}`;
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
    let dllName = builtinModuleName(emu, hModule) ?? '';
    for (const [n, m] of emu.loadedModules) {
      if (m.base === hModule || m.imageBase === hModule) { dllName = n; break; }
    }
    const thunk = emu._kernelGetProcThunk!(dllName.toUpperCase(), funcName);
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
      hModule = moduleHandle(emu.memory.readUTF16String(namePtr));
    }
    if (phModule) emu.memory.writeU32(phModule, hModule);
    return hModule ? 1 : 0;
  });

  // Libraries stay in memory, but a program may free one until that fails
  kernel32.register('FreeLibrary', 1, () => {
    const base = emu.readArg(0), count = emu.libraryCounts.get(base);
    const isLinked = count === undefined && (base === emu.pe.imageBase || !!builtinModuleName(emu, base) || [...emu.loadedModules.values()].some(module => module.base === base));
    if (!count && !isLinked) { emu.lastError = ERROR_MOD_NOT_FOUND; return 0; }
    if (count) emu.libraryCounts.set(base, count - 1);
    return 1;
  });

  kernel32.register('InitializeSListHead', 1, () => {
    const listHead = emu.readArg(0);
    if (listHead) {
      emu.memory.writeU32(listHead, 0);
      emu.memory.writeU32(listHead + 4, 0);
    }
    return 0;
  });
}
