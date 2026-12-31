import { acceleratorCommand } from './accelerators';
import type { Emulator } from '../../emulator';
import { encodeMBCS } from '../../memory';
import { findResourceForModule } from '../kernel32/resource';
import type { AccelEntry } from '../../../pe/types';
import { rvaToFileOffset } from '../../../pe/read';
import { WM_KEYDOWN, WM_SYSKEYDOWN, WM_CHAR, WM_SYSCHAR, WM_COMMAND, WM_SYSCOMMAND } from '../types';

const RT_STRING = 6;
const STRINGS_PER_BLOCK = 16;

/** String `id` of a module: the program itself unless `instance` is one of its DLLs */
export function loadString(emu: Emulator, instance: number, id: number): string {
  id &= 0xFFFF;
  if (![...emu.loadedModules.values()].some(m => m.base === instance)) return emu.loadStringResource(id) ?? '';
  const block = findResourceForModule(emu, instance, RT_STRING, Math.floor(id / STRINGS_PER_BLOCK) + 1);
  if (!block) return '';
  let address = block.imageBase + block.dataRva;
  for (let skip = id % STRINGS_PER_BLOCK; skip > 0; skip--) address += 2 + emu.memory.readU16(address) * 2;
  let text = '';
  for (let i = 1, length = emu.memory.readU16(address); i <= length; i++) text += String.fromCharCode(emu.memory.readU16(address + i * 2));
  return text;
}

export function registerResource(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  user32.register('LoadBitmapA', 2, () => {
    const hInstance = emu.readArg(0);
    const namePtr = emu.readArg(1);

    let resourceId: number;
    if (namePtr < 0x10000) {
      resourceId = namePtr;
    } else {
      const name = emu.memory.readCString(namePtr);
      resourceId = parseInt(name) || 0;
    }

    // Check if hInstance is a loaded DLL
    if (hInstance !== 0 && hInstance !== emu.pe.imageBase) {
      const result = emu.loadBitmapResourceFromModule(hInstance, resourceId);
      if (result) return result;
    }
    return emu.loadBitmapResource(resourceId);
  });

  user32.register('LoadBitmapW', 2, () => {
    const hInstance = emu.readArg(0);
    const namePtr = emu.readArg(1);
    let resourceId: number | string;
    if (namePtr < 0x10000) {
      resourceId = namePtr;
    } else {
      const name = emu.memory.readUTF16String(namePtr);
      const parsed = parseInt(name);
      resourceId = isNaN(parsed) ? name : parsed;
    }

    // Check if hInstance is a loaded DLL
    if (typeof resourceId === 'number' && hInstance !== 0 && hInstance !== emu.pe.imageBase) {
      const result = emu.loadBitmapResourceFromModule(hInstance, resourceId);
      if (result) return result;
    }

    // String-named resources: look up in PE resource directory from file
    if (typeof resourceId === 'string') {
      return emu.loadBitmapResourceByName(resourceId);
    }
    return emu.loadBitmapResource(resourceId);
  });

  user32.register('LoadStringA', 4, () => { // (instance, id, buffer, size)
    const text = loadString(emu, emu.readArg(0), emu.readArg(1));
    const buffer = emu.readArg(2), size = emu.readArg(3);
    if (!text || size === 0) return 0;
    const bytes = encodeMBCS(text).subarray(0, size - 1);
    emu.memory.copyFrom(buffer, bytes);
    emu.memory.writeU8(buffer + bytes.length, 0);
    return bytes.length;
  });

  // LoadStringW - writes wide chars to buffer
  user32.register('LoadStringW', 4, () => {
    const id = emu.readArg(1);
    const bufPtr = emu.readArg(2);
    const bufSize = emu.readArg(3);

    const str = loadString(emu, emu.readArg(0), id);
    if (!str || bufSize === 0) return 0;

    const maxChars = Math.min(str.length, bufSize - 1);
    for (let i = 0; i < maxChars; i++) {
      emu.memory.writeU16(bufPtr + i * 2, str.charCodeAt(i));
    }
    emu.memory.writeU16(bufPtr + maxChars * 2, 0);
    return maxChars;
  });

  const RT_ACCELERATOR = 9;

  function loadAccelTable(hInstance: number, resourceId: number | string): number {
    // Find the accelerator resource
    const entry = emu.findResourceEntry(RT_ACCELERATOR, resourceId);
    if (!entry) return emu.handles.alloc('accel', { entries: [] as AccelEntry[] });

    let fileOffset: number;
    try {
      fileOffset = rvaToFileOffset(entry.dataRva, emu.peInfo.sections);
    } catch {
      fileOffset = entry.dataRva;
    }

    const dv = new DataView(emu.arrayBuffer, fileOffset, entry.dataSize);
    const entries: AccelEntry[] = [];
    const count = Math.floor(entry.dataSize / 8);
    for (let i = 0; i < count; i++) {
      const off = i * 8;
      const fVirt = dv.getUint16(off, true);
      const key = dv.getUint16(off + 2, true);
      const cmd = dv.getUint16(off + 4, true);
      entries.push({ fVirt, key, cmd, keyName: '' });
      if (fVirt & 0x80) break; // last entry
    }

    return emu.handles.alloc('accel', { entries });
  }

  user32.register('LoadAcceleratorsA', 2, () => {
    const hInstance = emu.readArg(0);
    const namePtr = emu.readArg(1);
    const resourceId = namePtr < 0x10000 ? namePtr : emu.memory.readCString(namePtr);
    return loadAccelTable(hInstance, resourceId);
  });

  user32.register('LoadAcceleratorsW', 2, () => {
    const hInstance = emu.readArg(0);
    const namePtr = emu.readArg(1);
    const resourceId = namePtr < 0x10000 ? namePtr : emu.memory.readUTF16String(namePtr);
    return loadAccelTable(hInstance, resourceId);
  });

  function translateAccelImpl(): number {
    const hWnd = emu.readArg(0);
    const hAccTable = emu.readArg(1);
    const pMsg = emu.readArg(2);

    // MSG: window, message (+4), key (+8)
    const found = acceleratorCommand(emu, hAccTable, emu.memory.readU32(pMsg + 4), emu.memory.readU32(pMsg + 8));
    if (found) emu.postMessage(hWnd, found.message, (1 << 16) | found.command, 0); // 1: from an accelerator
    return found ? 1 : 0;
  }

  user32.register('TranslateAccelerator', 3, translateAccelImpl);
  user32.register('TranslateAcceleratorA', 3, translateAccelImpl);
  user32.register('TranslateAcceleratorW', 3, translateAccelImpl);

  user32.register('CreateIcon', 7, () => emu.handles.alloc('icon', {}));
  user32.register('DestroyIcon', 1, () => 1);
  user32.register('DestroyCursor', 1, () => 1);
  user32.register('GetIconInfo', 2, () => 0);

  // CopyImage(h, type, cx, cy, flags) → HANDLE — return same handle
  user32.register('CopyImage', 5, () => emu.readArg(0));
}
