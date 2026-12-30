import type { Emulator } from '../../emulator';
import type { Win16Module } from '../../emulator';
import { AtomTable } from '../atom-table';
import type { SelectorRun } from '../../ne-heap';
import { registerKernelSelectors } from './selectors';
import { registerKernelMemory } from './memory';
import { registerKernelFile } from './file';
import { registerKernelModule } from './module';
import { registerKernelTask } from './task';
import { registerKernelString } from './string';
import { registerKernelAtom } from './atom';
import { registerKernelResource } from './resource';
import { registerKernelProfile } from './profile';
import { registerKernelDos } from './dos';
import { registerKernelError } from './error';
import { registerKernelRegistry } from './registry';
import { registerGenericThunks } from './generic-thunks';
import { registerKernelMisc } from './misc';

/** Shared state across all KERNEL sub-modules */
export interface KernelState {
  /** Recyclable global-heap blocks by tile count */
  freeRuns: Map<number, Array<SelectorRun & { tiles: number }>>;
  /** Selectors and memory owned by each live global handle */
  globalRuns: Map<number, SelectorRun & { tiles: number }>;
  globalHandleToAddr: Map<number, number>;
  globalHandleToSize: Map<number, number>;
  globalHandleFlags: Map<number, number>;
  globalLockCount: Map<number, number>;
  /** Lazily created environment block and PSP, 0 until then */
  environmentSelector: number;
  pspSelector: number;
  localSizes: Map<number, number>;
  localLockCounts: Map<number, number>;
  localRelocations?: Map<number, number>;
  atoms: AtomTable;
  moduleHandles: Map<string, number>;
  nextModuleHandle: number;
  savedStack: { ss: number; sp: number } | null;
  lastError: number;
}

export function registerWin16Kernel(emu: Emulator): void {
  const kernel = emu.registerModule16('KERNEL');

  const state: KernelState = {
    freeRuns: new Map(),
    globalRuns: new Map(),
    globalHandleToAddr: new Map(),
    globalHandleToSize: new Map(),
    globalHandleFlags: new Map(),
    globalLockCount: new Map(),
    environmentSelector: 0,
    pspSelector: 0,
    localSizes: new Map(),
    localLockCounts: new Map(),
    atoms: new AtomTable(),
    moduleHandles: new Map(),
    nextModuleHandle: 2,
    savedStack: null,
    lastError: 0,
  };

  registerKernelMemory(kernel, emu, state);
  registerKernelSelectors(kernel, emu);
  registerKernelFile(kernel, emu);
  registerKernelModule(kernel, emu, state);
  registerKernelTask(kernel, emu, state);
  registerKernelString(kernel, emu, state);
  registerKernelAtom(kernel, emu, state);
  registerKernelResource(kernel, emu, state);
  registerKernelProfile(kernel, emu);
  registerKernelDos(kernel, emu, state);
  registerKernelError(kernel, emu, state);
  registerKernelRegistry(kernel, emu, state);
  registerKernelMisc(kernel, emu, state);
  registerGenericThunks(kernel, emu);
}
