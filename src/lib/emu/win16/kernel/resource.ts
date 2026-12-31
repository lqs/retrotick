import type { Emulator, Win16Module } from '../../emulator';
import type { KernelState } from './index';
import { findNEResource, type FoundResource } from '../../ne-resources';
import { openDosFile } from '../../dos/file';
import { HFILE_ERROR } from '../open-file';
import { allocGlobal } from './global-heap';

export function registerKernelResource(kernel: Win16Module, emu: Emulator, state: KernelState): void {
  // Map from FindResource handle → resource entry
  const resHandleMap = new Map<number, FoundResource>();
  // Map from FindResource handle → global handle of the loaded data
  const loadedResMap = new Map<number, number>();
  let nextResHandle = 0x100;

  /** Decode a resource name/type: an integer (MAKEINTRESOURCE or "#123") or a string */
  function readResId(raw: number): { id: number; name: string | null } {
    if ((raw >>> 16) === 0) return { id: raw & 0xFFFF, name: null };
    const name = emu.memory.readCString(emu.resolveFarPtr(raw));
    if (/^#\d+$/.test(name)) return { id: parseInt(name.substring(1), 10), name: null };
    return { id: 0, name };
  }

  function findResEntry(instance: number, typeId: number, typeName: string | null, resId: number, resName: string | null): FoundResource | null {
    return findNEResource(emu, instance, r => {
      if (typeName) {
        if (r.typeName?.toUpperCase() !== typeName.toUpperCase()) return false;
      } else if (!typeId || r.typeID !== typeId) return false;
      if (resName) return r.name?.toUpperCase() === resName.toUpperCase();
      return resId !== 0 && r.id === resId;
    });
  }

  // --- Ordinal 60: FindResource(hInst, lpName, lpType) — 10 bytes (word+str+str) ---
  kernel.register('FindResource', 10, () => {
    const [hInst, lpName, lpType] = emu.readPascalArgs16([2, 4, 4]);

    const { id: typeId, name: typeName } = readResId(lpType);
    const { id: resId, name: resName } = readResId(lpName);

    const found = findResEntry(hInst, typeId, typeName, resId, resName);
    if (!found) {
      console.warn(`[RES16] FindResource: type=${typeName ?? typeId} id=${resId} name=${resName} — not found`);
      return 0;
    }

    const handle = nextResHandle++;
    resHandleMap.set(handle, found);
    console.log(`[RES16] FindResource: type=${typeName ?? typeId} id=${resId} name=${resName} → handle=0x${handle.toString(16)} offset=0x${found.entry.fileOffset.toString(16)} len=${found.entry.length}`);
    return handle;
  }, 60);

  // --- Ordinal 61: LoadResource(hInst, hResInfo) — 4 bytes (word+word) ---
  kernel.register('LoadResource', 4, () => {
    const [hInst, hResInfo] = emu.readPascalArgs16([2, 2]);
    const found = resHandleMap.get(hResInfo);
    if (!found) {
      console.warn(`[RES16] LoadResource: invalid handle 0x${hResInfo.toString(16)}`);
      return 0;
    }

    // Check if already loaded
    const existing = loadedResMap.get(hResInfo);
    if (existing !== undefined && state.globalHandleToAddr.has(existing)) return existing;

    // Copy resource data from file into a global block
    const { entry, file } = found;
    const hGlobal = allocGlobal(emu, state, entry.length);
    if (!hGlobal) return 0;
    const ptr = state.globalHandleToAddr.get(hGlobal)!;
    emu.memory.copyFrom(ptr, new Uint8Array(file, entry.fileOffset, entry.length));

    loadedResMap.set(hResInfo, hGlobal);
    console.log(`[RES16] LoadResource: handle=0x${hResInfo.toString(16)} → hGlobal=0x${hGlobal.toString(16)} len=${entry.length}`);
    return hGlobal;
  }, 61);

  // --- Ordinal 62: LockResource(hResData) — 2 bytes (word) ---
  kernel.register('LockResource', 2, () => {
    const hRes = emu.readArg16(0);
    const ptr = state.globalHandleToAddr.get(hRes);
    if (ptr === undefined) {
      console.warn(`[RES16] LockResource: unknown handle 0x${hRes.toString(16)}`);
      return 0;
    }
    return ptr;
  }, 62);

  // --- Ordinal 63: FreeResource(hResData) — 2 bytes (word) ---
  kernel.register('FreeResource', 2, () => 0, 63);

  // --- Ordinal 64: AccessResource(hInst, hResInfo) — 4 bytes: the module's file, open at the resource ---
  kernel.register('AccessResource', 4, () => {
    const found = resHandleMap.get(emu.readPascalArgs16([2, 2])[1]);
    if (!found) return HFILE_ERROR;
    const data = new Uint8Array(found.file);
    return openDosFile(emu, {
      path: found.path.toUpperCase(), access: 0, pos: found.entry.fileOffset, data, size: data.length, modified: false,
    });
  }, 64);

  // --- Ordinal 65: SizeofResource(word word) — 4 bytes ---
  kernel.register('SizeofResource', 4, () => {
    const [hInst, hResInfo] = emu.readPascalArgs16([2, 2]);
    return resHandleMap.get(hResInfo)?.entry.length ?? 0;
  }, 65);

  // --- Ordinal 66: AllocResource(word word long) — 8 bytes (word+word+long) ---
  kernel.register('AllocResource', 8, () => 0, 66);

  // --- Ordinal 67: SetResourceHandler(word str segptr) — 10 bytes (word+str+segptr) ---
  kernel.register('SetResourceHandler', 10, () => 0, 67);
}
