import type { Emulator } from '../../emulator';
import { ERROR_NO_MORE_ITEMS, HEAP_ZERO_MEMORY } from '../types';

const HEAP_HANDLE = 0x10000, LARGEST_FREE_BLOCK = 0x100000;

function heapAlloc(emu: Emulator, size: number, flags: number): number {
  const addr = emu.allocHeap(size);
  // allocHeap already zero-fills, so HEAP_ZERO_MEMORY is always satisfied
  return addr;
}

export function registerHeap(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');

  kernel32.register('HeapCreate', 3, () => {
    return HEAP_HANDLE; // pseudo heap handle
  });

  kernel32.register('GetProcessHeap', 0, () => {
    return HEAP_HANDLE;
  });

  kernel32.register('HeapAlloc', 3, () => {
    const _hHeap = emu.readArg(0);
    const flags = emu.readArg(1);
    const size = emu.readArg(2);
    return heapAlloc(emu, size, flags);
  });

  kernel32.register('HeapReAlloc', 4, () => {
    const _hHeap = emu.readArg(0);
    const flags = emu.readArg(1);
    const ptr = emu.readArg(2);
    const size = emu.readArg(3);
    return emu.reallocHeap(ptr, size);
  });

  kernel32.register('HeapFree', 3, () => {
    // no-op
    return 1;
  });

  kernel32.register('HeapSize', 3, () => {
    const _hHeap = emu.readArg(0);
    const _flags = emu.readArg(1);
    const ptr = emu.readArg(2);
    return emu.heapSize(ptr);
  });

  kernel32.register('HeapDestroy', 1, () => 1);

  // HeapWalk(heap, entry): the blocks of a heap are not listed
  kernel32.register('HeapWalk', 2, () => { emu.lastError = ERROR_NO_MORE_ITEMS; return 0; });

  // HeapCompact(heap, flags): the size of the largest free block
  kernel32.register('HeapCompact', 2, () => LARGEST_FREE_BLOCK);
  kernel32.register('HeapLock', 1, () => 1);
  kernel32.register('HeapUnlock', 1, () => 1);

  kernel32.register('HeapValidate', 3, () => 1); // always valid

  kernel32.register('GlobalAlloc', 2, () => {
    const _flags = emu.readArg(0);
    const size = emu.readArg(1);
    return heapAlloc(emu, size, HEAP_ZERO_MEMORY);
  });

  kernel32.register('GlobalLock', 1, () => {
    return emu.readArg(0); // Return same pointer
  });

  kernel32.register('GlobalUnlock', 1, () => {
    return 1;
  });

  kernel32.register('GlobalFree', 1, () => {
    return 0;
  });

  kernel32.register('GlobalReAlloc', 3, () => {
    const hMem = emu.readArg(0);
    const size = emu.readArg(1);
    return emu.reallocHeap(hMem, size);
  });

  kernel32.register('GlobalHandle', 1, () => emu.readArg(0));

  kernel32.register('GlobalSize', 1, () => {
    const hMem = emu.readArg(0);
    return emu.heapSize(hMem);
  });

  kernel32.register('GlobalCompact', 1, () => 0x1000000); // 16MB free
  kernel32.register('GlobalFlags', 1, () => 0); // GMEM_FIXED

  kernel32.register('LocalAlloc', 2, () => {
    const _flags = emu.readArg(0);
    const size = emu.readArg(1);
    return heapAlloc(emu, size, HEAP_ZERO_MEMORY);
  });

  kernel32.register('LocalFree', 1, () => {
    return 0;
  });

  kernel32.register('LocalReAlloc', 3, () => {
    const hMem = emu.readArg(0);
    const size = emu.readArg(1);
    const _flags = emu.readArg(2);
    return emu.reallocHeap(hMem, size);
  });

  kernel32.register('LocalLock', 1, () => {
    return emu.readArg(0);
  });

  kernel32.register('LocalUnlock', 1, () => {
    return 1;
  });

  kernel32.register('LocalHandle', 1, () => emu.readArg(0));

  kernel32.register('LocalSize', 1, () => {
    const hMem = emu.readArg(0);
    return emu.heapSize(hMem);
  });

  kernel32.register('IsBadReadPtr', 2, () => 0);
  kernel32.register('IsBadWritePtr', 2, () => 0);

  kernel32.register('IsBadStringPtrA', 2, () => {
    return 0;
  });

  kernel32.register('IsBadStringPtrW', 2, () => {
    return 0;
  });

  // Memory of the emulated PC, a third of it in use
  const MB = 1024 * 1024;
  const MEMORY_LOAD = 33, TOTAL_PHYSICAL = 1024 * MB, FREE_PHYSICAL = 683 * MB, TOTAL_PAGE_FILE = 2047 * MB, FREE_PAGE_FILE = 1706 * MB;
  const TOTAL_VIRTUAL = 0x7FFE0000, FREE_VIRTUAL = 0x7FF00000;
  const MEMORY_AMOUNTS = [TOTAL_PHYSICAL, FREE_PHYSICAL, TOTAL_PAGE_FILE, FREE_PAGE_FILE, TOTAL_VIRTUAL, FREE_VIRTUAL];
  const SIZEOF_MEMORYSTATUS = 32, SIZEOF_MEMORYSTATUSEX = 64;

  kernel32.register('GlobalMemoryStatus', 1, () => {
    const ptr = emu.readArg(0);
    if (ptr) [SIZEOF_MEMORYSTATUS, MEMORY_LOAD, ...MEMORY_AMOUNTS].forEach((value, i) => emu.memory.writeU32(ptr + i * 4, value));
    return 0;
  });

  kernel32.register('GlobalMemoryStatusEx', 1, () => {
    const ptr = emu.readArg(0);
    if (!ptr || emu.memory.readU32(ptr) !== SIZEOF_MEMORYSTATUSEX) return 0;
    emu.memory.writeU32(ptr + 4, MEMORY_LOAD);
    // The amounts have 64 bits; the last one is the extended memory, always 0
    [...MEMORY_AMOUNTS, 0].forEach((value, i) => { emu.memory.writeU32(ptr + 8 + i * 8, value); emu.memory.writeU32(ptr + 12 + i * 8, 0); });
    return 1;
  });
}
