import type { Memory } from '../memory';
import type { Emulator } from '../emulator';

// Conventional memory as DOS keeps it: a chain of blocks, each behind a one-paragraph
// header (type, owner PSP, size in paragraphs).

const MCB_MIDDLE = 0x4D, MCB_LAST = 0x5A;
const MCB_OWNER = 1, MCB_SIZE = 3;
const PARAGRAPH = 16;
const DEFAULT_FIRST_MCB = 0x0060;
/** Bound on chain walks, in case a program has destroyed the chain */
const MAX_BLOCKS = 1000;

export const ERROR_MCB_DESTROYED = 7;
export const ERROR_NOT_ENOUGH_MEMORY = 8;
export const OWNER_FREE = 0;

interface Block { header: number; segment: number; type: number; owner: number; size: number }

function readBlock(mem: Memory, segment: number): Block {
  const header = (segment - 1) * PARAGRAPH;
  return {
    header, segment, type: mem.readU8(header),
    owner: mem.readU16(header + MCB_OWNER), size: mem.readU16(header + MCB_SIZE),
  };
}

function writeBlock(mem: Memory, segment: number, type: number, owner: number, size: number): void {
  const header = (segment - 1) * PARAGRAPH;
  mem.writeU8(header, type);
  mem.writeU16(header + MCB_OWNER, owner);
  mem.writeU16(header + MCB_SIZE, size);
}

const isValid = (block: Block) => block.type === MCB_MIDDLE || block.type === MCB_LAST;

function* walk(emu: Emulator): Generator<Block> {
  let segment = (emu._dosMcbFirstSeg || DEFAULT_FIRST_MCB) + 1;
  for (let i = 0; i < MAX_BLOCKS; i++) {
    const block = readBlock(emu.memory, segment);
    if (!isValid(block)) return;
    yield block;
    if (block.type === MCB_LAST) return;
    segment += block.size + 1;
  }
}

/** The block at `segment` grown over the free blocks that follow it */
function absorbFree(mem: Memory, segment: number): Block {
  const block = readBlock(mem, segment);
  for (let i = 0; i < MAX_BLOCKS && block.type === MCB_MIDDLE; i++) {
    const next = readBlock(mem, segment + block.size + 1);
    if (!isValid(next) || next.owner !== OWNER_FREE) break;
    block.size += next.size + 1;
    block.type = next.type;
  }
  return block;
}

function mergeFree(emu: Emulator): void {
  for (const block of walk(emu)) {
    if (block.owner !== OWNER_FREE) continue;
    const merged = absorbFree(emu.memory, block.segment);
    writeBlock(emu.memory, merged.segment, merged.type, OWNER_FREE, merged.size);
    block.type = merged.type; // the walk goes on behind the merged block
    block.size = merged.size;
  }
}

/** Give the first `paras` of a block to `owner` and leave the rest free */
function take(mem: Memory, block: Block, owner: number, paras: number): void {
  const rest = block.size - paras - 1;
  if (rest < 0) {
    writeBlock(mem, block.segment, block.type, owner, block.size);
    return;
  }
  writeBlock(mem, block.segment, MCB_MIDDLE, owner, paras);
  writeBlock(mem, block.segment + paras + 1, block.type, OWNER_FREE, rest);
}

/** Allocate the first block that fits; returns its segment, or 0 */
export function allocateMemory(emu: Emulator, paras: number, owner: number): number {
  mergeFree(emu);
  for (const block of walk(emu)) {
    if (block.owner !== OWNER_FREE || block.size < paras) continue;
    take(emu.memory, block, owner, paras);
    return block.segment;
  }
  return 0;
}

/** The largest free block */
export function largestFreeBlock(emu: Emulator): { segment: number; size: number } {
  mergeFree(emu);
  let best = { segment: 0, size: 0 };
  for (const block of walk(emu)) if (block.owner === OWNER_FREE && block.size > best.size) best = block;
  return best;
}

/** Allocate `paras` at `segment`, which must lie in a free block with room for a header below it */
export function allocateMemoryAt(emu: Emulator, segment: number, paras: number, owner: number): void {
  const { memory } = emu;
  for (const block of walk(emu)) {
    const end = block.segment + block.size;
    if (block.owner !== OWNER_FREE || segment < block.segment || segment + paras > end) continue;
    if (segment > block.segment) {
      writeBlock(memory, block.segment, MCB_MIDDLE, OWNER_FREE, segment - 1 - block.segment);
      writeBlock(memory, segment, block.type, OWNER_FREE, end - segment);
    }
    take(memory, readBlock(memory, segment), owner, paras);
    return;
  }
}

/** Make `owner` the owner of the block at `segment` */
export function setMemoryOwner(emu: Emulator, segment: number, owner: number): void {
  const block = readBlock(emu.memory, segment);
  if (isValid(block)) emu.memory.writeU16(block.header + MCB_OWNER, owner);
}

/** Resize a block in place; on failure tells the DOS error and the largest possible size */
export function resizeMemory(emu: Emulator, segment: number, paras: number): { error: number; largest: number } {
  const block = readBlock(emu.memory, segment);
  if (!isValid(block)) return { error: ERROR_MCB_DESTROYED, largest: 0 };
  const grown = absorbFree(emu.memory, segment);
  if (paras > grown.size) return { error: ERROR_NOT_ENOUGH_MEMORY, largest: grown.size };
  take(emu.memory, grown, block.owner, paras);
  return { error: 0, largest: grown.size };
}

/** Free every block that belongs to a program */
export function freeProgramMemory(emu: Emulator, psp: number): void {
  for (const block of walk(emu)) if (block.owner === psp) setMemoryOwner(emu, block.segment, OWNER_FREE);
}

/** Size in paragraphs of the block at `segment` */
export function memoryBlockSize(emu: Emulator, segment: number): number {
  return readBlock(emu.memory, segment).size;
}
