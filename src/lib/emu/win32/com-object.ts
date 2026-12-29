import type { Emulator } from '../emulator';

const S_OK = 0;
const POINTER_SIZE = 4;

export type ComMethods = Record<number, (() => number | undefined) | undefined>;

/** Create a COM object whose vtable entries call `methods`. `argCounts` gives each
 *  method's stack arguments including `this`; methods without an entry take only `this`. */
export function createComObject(
  emu: Emulator, name: string, methodCount: number, methods: ComMethods, argCounts: Record<number, number> = {},
): number {
  const vtable = emu.allocHeap(methodCount * POINTER_SIZE);
  const object = emu.allocHeap(POINTER_SIZE);
  emu.memory.writeU32(object, vtable);
  for (let i = 0; i < methodCount; i++) {
    const method = `${name}_Method${i}`;
    const handler = methods[i] ?? (() => {
      console.log(`Unimplemented COM: ${method} (vtable offset 0x${(i * POINTER_SIZE).toString(16)})`);
      return S_OK;
    });
    const thunk = emu._kernelMakeComThunk!(method, (argCounts[i] ?? 1) * POINTER_SIZE, handler);
    emu.memory.writeU32(vtable + i * POINTER_SIZE, thunk);
  }
  return object;
}
