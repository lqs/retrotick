import type { Emulator } from '../../emulator';
import type { KernelState } from './index';
import { mapSelectorRun, reserveSelectors, type SelectorRun } from '../../ne-heap';
import { TILE_SIZE } from '../../ne-selectors';

// Win16 global heap.
//
// Every block starts on a 64KB boundary and its handle is its first selector. Huge
// blocks span several selectors, __AHINCR apart, that map consecutive 64KB pieces of
// contiguous linear memory.

const tileCount = (size: number): number => Math.max(1, Math.ceil(size / TILE_SIZE));

/** Allocate a zero-filled global block; returns its selector (= handle) or 0 */
export function allocGlobal(emu: Emulator, state: KernelState, size: number, flags = 0): number {
  const allocSize = size || 1;
  const tiles = tileCount(allocSize);
  const run = state.freeRuns.get(tiles)?.pop() ?? reserveSelectors(emu, tiles);
  if (!run) return 0;
  mapSelectorRun(emu, run, allocSize);
  emu.memory.fill(run.addr, allocSize, 0);

  const { selector } = run;
  state.globalRuns.set(selector, { ...run, tiles });
  state.globalHandleToAddr.set(selector, run.addr);
  state.globalHandleToSize.set(selector, allocSize);
  state.globalHandleFlags.set(selector, flags & 0xFFFF);
  state.globalLockCount.set(selector, 0);
  return selector;
}

export function freeGlobal(emu: Emulator, state: KernelState, handle: number): void {
  const addr = state.globalHandleToAddr.get(handle);
  if (addr === undefined) return;
  // A block that moved while growing keeps its old handle as an alias of the new
  // memory; only recycle when the handle still names the run it was created with.
  const run = state.globalRuns.get(handle);
  if (run && run.addr === addr) {
    const list = state.freeRuns.get(run.tiles);
    if (list) list.push(run);
    else state.freeRuns.set(run.tiles, [run]);
    state.globalRuns.delete(handle);
  }
  state.globalHandleToAddr.delete(handle);
  state.globalHandleToSize.delete(handle);
  state.globalHandleFlags.delete(handle);
  state.globalLockCount.delete(handle);
}

/**
 * Resize a block. It stays in place (and keeps its handle) unless it needs more
 * tiles than it owns; then it moves and the new handle is returned.
 */
export function reallocGlobal(emu: Emulator, state: KernelState, handle: number, size: number): number {
  const newSize = size || 1;
  const oldAddr = state.globalHandleToAddr.get(handle) ?? emu.cpu.segBases.get(handle);
  if (oldAddr === undefined) return 0;
  // Segments that came from the executable are not tracked: they own a full tile.
  const oldSize = state.globalHandleToSize.get(handle) ?? TILE_SIZE;
  const owned: SelectorRun & { tiles: number } = state.globalRuns.get(handle)
    ?? { selector: handle, addr: oldAddr, tiles: tileCount(oldSize) };

  if (owned.addr === oldAddr && tileCount(newSize) <= owned.tiles) {
    if (newSize > oldSize) emu.memory.fill(oldAddr + oldSize, newSize - oldSize, 0);
    mapSelectorRun(emu, owned, newSize);
    state.globalHandleToAddr.set(handle, oldAddr);
    state.globalHandleToSize.set(handle, newSize);
    return handle;
  }

  const newHandle = allocGlobal(emu, state, newSize, state.globalHandleFlags.get(handle) ?? 0);
  if (!newHandle) return 0;
  const newAddr = state.globalHandleToAddr.get(newHandle)!;
  emu.memory.copyBlock(newAddr, oldAddr, Math.min(oldSize, newSize));
  state.globalLockCount.set(newHandle, state.globalLockCount.get(handle) ?? 0);
  // Callers that ignore the returned handle keep using the old one, so leave it
  // pointing at the moved block.
  state.globalHandleToAddr.set(handle, newAddr);
  state.globalHandleToSize.set(handle, newSize);
  mapSelectorRun(emu, { selector: handle, addr: newAddr }, Math.min(newSize, TILE_SIZE));
  return newHandle;
}
