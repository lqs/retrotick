import type { NeCpu } from './machine/ne-machine';
import type { Emulator } from './emulator';
import type { NeMemory } from './machine/ne-machine';
import {
  FIRST_PROGRAM_SELECTOR, LARGE_BLOCK_END_TILE, LARGE_BLOCK_FIRST_TILE, SELECTOR_STEP, TILE_SIZE, alignSelector,
} from './ne-selectors';

/** Consecutive selectors and the contiguous linear memory behind them */
export interface SelectorRun { selector: number; addr: number }

/** Reserve selectors plus memory for `tiles` 64KB tiles; null when either runs out. */
export function reserveSelectors(emu: Emulator, tiles: number): SelectorRun | null {
  const selector = alignSelector(Math.max(Math.ceil(emu.heapPtr / TILE_SIZE), FIRST_PROGRAM_SELECTOR));
  const next = selector + tiles * SELECTOR_STEP;
  if (next > LARGE_BLOCK_FIRST_TILE) return null;

  let addr = selector * TILE_SIZE;
  if (tiles > SELECTOR_STEP) {
    addr = emu.virtualPtr;
    if (addr + tiles * TILE_SIZE > LARGE_BLOCK_END_TILE * TILE_SIZE) return null;
    emu.virtualPtr = addr + tiles * TILE_SIZE;
  }
  emu.heapPtr = next * TILE_SIZE;
  return { selector, addr };
}

/** Point the selectors of a run at the first `size` bytes of its memory. */
export function mapSelectorRun(emu: Emulator, { selector, addr }: SelectorRun, size: number): void {
  const memory = emu.memory as unknown as NeMemory;
  for (let offset = 0, sel = selector; offset < size; offset += TILE_SIZE, sel += SELECTOR_STEP) {
    // A far pointer made of any of the selectors also works as a linear address
    memory.aliasTile(sel, (addr + offset) / TILE_SIZE);
    emu.cpu.segBases.set(sel, addr + offset);
    (emu.cpu as NeCpu).segLimits.set(sel, size - offset - 1);
  }
}

/**
 * Bump allocation for data the API layer hands to programs. Blocks up to 64KB never
 * cross a tile, so their linear address is also a valid far pointer.
 */
export function allocNeHeap(emu: Emulator, size: number): number {
  if (size > TILE_SIZE) {
    const run = reserveSelectors(emu, Math.ceil(size / TILE_SIZE));
    if (!run) return 0;
    mapSelectorRun(emu, run, size);
    return run.addr;
  }
  const used = emu.heapPtr % TILE_SIZE;
  if (used === 0 || used + size > TILE_SIZE) {
    const run = reserveSelectors(emu, 1);
    if (!run) return 0;
    mapSelectorRun(emu, run, TILE_SIZE);
    emu.heapPtr = run.addr + size;
    return run.addr;
  }
  const addr = emu.heapPtr;
  emu.heapPtr += size;
  // An exactly filled tile must not be mistaken for the untouched next one
  if (used + size === TILE_SIZE) emu.heapPtr = (addr - used) + SELECTOR_STEP * TILE_SIZE;
  return addr;
}
