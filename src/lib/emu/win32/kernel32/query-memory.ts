import type { Emulator } from '../../emulator';

const SIZEOF_MEMORY_BASIC_INFORMATION = 28, PAGE_SIZE = 0x1000;
const MEM_COMMIT = 0x1000, MEM_PRIVATE = 0x20000, MEM_IMAGE = 0x1000000, PAGE_READWRITE = 4;
/** Fields of the thread's block that say where its stack is */
const TEB_STACK_BASE = 4, TEB_STACK_LIMIT = 8;

/** Start of what an address was allocated with. Programs look up the module of some code, and the room on their stack, with it */
function allocationOf(emu: Emulator, address: number): { base: number; type: number } {
  const teb = emu.cpu?.fsBase;
  if (teb) {
    const limit = emu.memory.readU32(teb + TEB_STACK_LIMIT) >>> 0;
    if (address >= limit && address < emu.memory.readU32(teb + TEB_STACK_BASE) >>> 0) return { base: limit, type: MEM_PRIVATE };
  }
  for (const { imageBase, sizeOfImage = 0 } of [emu.pe, ...emu.loadedModules.values()]) {
    if (address >= imageBase && address < imageBase + sizeOfImage) return { base: imageBase, type: MEM_IMAGE };
  }
  return { base: address & ~(PAGE_SIZE - 1), type: MEM_PRIVATE };
}

/** VirtualQuery, one page at a time */
export function queryMemory(emu: Emulator, address: number, buffer: number, size: number): number {
  if (!buffer || size < SIZEOF_MEMORY_BASIC_INFORMATION) return 0;
  const page = (address & ~(PAGE_SIZE - 1)) >>> 0, { base, type } = allocationOf(emu, address);
  const runtime = emu._v86Runtime as { kQuery?: (page: number) => { state: number; protect: number } } | null;
  const { state, protect } = runtime?.kQuery?.(page) ?? { state: MEM_COMMIT, protect: PAGE_READWRITE };
  // Base of the page and of the allocation, its protection, size, state, protection, type
  [page, base, protect || PAGE_READWRITE, PAGE_SIZE, state, protect || PAGE_READWRITE, type]
    .forEach((value, i) => emu.memory.writeU32(buffer + i * 4, value));
  return SIZEOF_MEMORY_BASIC_INFORMATION;
}
