import type { Emulator } from '../../emulator';
import { TILE_SIZE } from '../../ne-selectors';

// Win16 local heaps: small blocks inside a data segment.
//
// A fixed block's handle is its offset. The handle of a movable block is the offset of an
// entry in a table inside the segment, whose first word is the offset of the block. Programs
// (the runtime of Visual Basic among them) read that word instead of calling LocalLock.

export const LMEM_MOVEABLE = 0x0002, LMEM_MODIFY = 0x0080;
const LMEM_DISCARDED = 0x40, LOCK_COUNT_MASK = 0xFF;
const ALIGNMENT = 4;
/** Offset 0 means failure, so nothing may start there */
const HEAP_HEADER = 4;
const ENTRIES_PER_TABLE = 16, SIZEOF_ENTRY = 4, ENTRY_FLAGS = 2, ENTRY_LOCKS = 3;
/** Entries lie halfway between multiples of four, where no fixed block starts */
const ENTRY_OFFSET = 2;
/** Room left between a heap and the stack above it */
const STACK_GUARD = 256;

interface Block { offset: number; size: number }

interface LocalHeap {
  start: number;
  /** Where the segment, or the stack in it, puts an end to growing */
  limit: number;
  /** In the order of their offsets */
  blocks: Block[];
  handles: Set<number>;
  freeHandles: number[];
}

const align = (n: number) => (n + ALIGNMENT - 1) & -ALIGNMENT;

export class LocalHeaps {
  private heaps = new Map<number, LocalHeap>();
  /** Called when a heap needs more of its segment than the program has asked for */
  growSegment: (selector: number, size: number) => void = () => {};

  constructor(private emu: Emulator) {}

  init(selector: number, start: number): void {
    const { emu } = this, { ne } = emu;
    const base = emu.cpu.segBase(selector);
    let limit = TILE_SIZE;
    if (ne && emu.cpu.segBase(ne.stackSegSelector) === base) {
      const stackBottom = ne.stackTop - ne.stackSize - base;
      if (stackBottom > start) limit = stackBottom - STACK_GUARD;
    }
    this.heaps.set(selector, { start: align(Math.max(start, HEAP_HEADER) + HEAP_HEADER), limit, blocks: [], handles: new Set(), freeHandles: [] });
  }

  private heap(): LocalHeap {
    const { ds } = this.emu.cpu;
    if (!this.heaps.has(ds)) this.init(ds, this.emu.segStaticEnd.get(ds) ?? 0);
    return this.heaps.get(ds)!;
  }

  private linear(offset: number): number { return this.emu.cpu.segBase(this.emu.cpu.ds) + offset; }

  private findBlock({ blocks }: LocalHeap, offset: number): number {
    let low = 0, high = blocks.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1, at = blocks[middle].offset;
      if (at === offset) return middle;
      if (at < offset) low = middle + 1; else high = middle - 1;
    }
    return -1;
  }

  /** Room for `size` bytes, filled with zeros; 0 when there is none */
  private allocBlock(heap: LocalHeap, size: number): number {
    const { blocks } = heap, needed = align(size || 1);
    let offset = heap.start, index = 0;
    for (; index < blocks.length && blocks[index].offset - offset < needed; index++) {
      offset = blocks[index].offset + align(blocks[index].size || 1);
    }
    if (index === blocks.length) {
      if (offset + needed > heap.limit) return 0;
      this.growSegment(this.emu.cpu.ds, offset + needed);
    }
    blocks.splice(index, 0, { offset, size });
    this.emu.memory.fill(this.linear(offset), needed, 0);
    return offset;
  }

  private freeBlock(heap: LocalHeap, offset: number): boolean {
    const index = this.findBlock(heap, offset);
    if (index >= 0) heap.blocks.splice(index, 1);
    return index >= 0;
  }

  private newHandle(heap: LocalHeap): number {
    if (!heap.freeHandles.length) {
      const table = this.allocBlock(heap, ENTRY_OFFSET + ENTRIES_PER_TABLE * SIZEOF_ENTRY);
      if (!table) return 0;
      for (let i = ENTRIES_PER_TABLE - 1; i >= 0; i--) heap.freeHandles.push(table + ENTRY_OFFSET + i * SIZEOF_ENTRY);
    }
    const handle = heap.freeHandles.pop()!;
    heap.handles.add(handle);
    return handle;
  }

  private setEntry(handle: number, offset: number): void {
    this.emu.memory.writeU16(this.linear(handle), offset);
    this.emu.memory.writeU8(this.linear(handle) + ENTRY_FLAGS, offset ? 0 : LMEM_DISCARDED);
  }

  alloc(flags: number, size: number): number {
    const heap = this.heap();
    if (!(flags & LMEM_MOVEABLE)) return this.allocBlock(heap, size);
    const handle = this.newHandle(heap);
    if (!handle) return 0;
    const offset = size ? this.allocBlock(heap, size) : 0;
    if (size && !offset) { this.free(handle); return 0; }
    this.setEntry(handle, offset);
    this.emu.memory.writeU8(this.linear(handle) + ENTRY_LOCKS, 0);
    return handle;
  }

  /** Where the block of a handle is */
  offsetOf(handle: number): number {
    return this.heap().handles.has(handle) ? this.emu.memory.readU16(this.linear(handle)) : handle;
  }

  /** The handle of the block at an offset */
  handleOf(offset: number): number {
    for (const handle of this.heap().handles) if (this.offsetOf(handle) === offset) return handle;
    return offset;
  }

  size(handle: number): number {
    const heap = this.heap();
    return heap.blocks[this.findBlock(heap, this.offsetOf(handle))]?.size ?? 0;
  }

  /** 0 when the block is gone, or else the handle again */
  free(handle: number): number {
    const heap = this.heap(), offset = this.offsetOf(handle);
    if (heap.handles.delete(handle)) {
      heap.freeHandles.push(handle);
      if (offset) this.freeBlock(heap, offset);
      return 0;
    }
    return this.freeBlock(heap, offset) ? 0 : handle;
  }

  realloc(handle: number, size: number, flags: number): number {
    if (flags & LMEM_MODIFY) return handle;
    const heap = this.heap(), movable = heap.handles.has(handle), offset = this.offsetOf(handle);
    const index = this.findBlock(heap, offset), block = heap.blocks[index];
    if (!block && !movable) return 0;
    if (movable && !size) {
      if (offset) this.freeBlock(heap, offset);
      this.setEntry(handle, 0);
      return handle;
    }
    const oldSize = block?.size ?? 0;
    const end = heap.blocks[index + 1]?.offset ?? heap.limit;
    if (block && offset + align(size) <= end) {
      if (index === heap.blocks.length - 1) this.growSegment(this.emu.cpu.ds, offset + align(size));
      if (size > oldSize) this.emu.memory.fill(this.linear(offset + oldSize), size - oldSize, 0);
      block.size = size;
      return handle;
    }
    const moved = this.allocBlock(heap, size);
    if (!moved) return 0;
    if (block) {
      this.emu.memory.copyBlock(this.linear(moved), this.linear(offset), Math.min(oldSize, size));
      this.freeBlock(heap, offset);
    }
    if (!movable) return moved;
    this.setEntry(handle, moved);
    return handle;
  }

  /** Change the number of locks of a movable block; returns the new one */
  lock(handle: number, change: number): number {
    if (!this.heap().handles.has(handle)) return 0;
    const at = this.linear(handle) + ENTRY_LOCKS;
    const count = Math.max(0, Math.min(LOCK_COUNT_MASK, this.emu.memory.readU8(at) + change));
    this.emu.memory.writeU8(at, count);
    return count;
  }

  flags(handle: number): number {
    if (!this.heap().handles.has(handle)) return 0;
    return (this.emu.memory.readU8(this.linear(handle) + ENTRY_FLAGS) << 8) | this.lock(handle, 0);
  }

  /** The largest block that would fit */
  largestFree(): number {
    const heap = this.heap();
    let largest = 0, offset = heap.start;
    for (const block of heap.blocks) {
      largest = Math.max(largest, block.offset - offset);
      offset = block.offset + align(block.size || 1);
    }
    return Math.max(largest, heap.limit - offset, 0);
  }
}
