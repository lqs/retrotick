import type { Emulator } from '../../emulator';
import { ERROR_INVALID_PARAMETER } from '../types';

const TEB_TLS_SLOTS = 0xE10, TEB_TLS_EXPANSION = 0xF94, TLS_SLOTS = 64, TLS_EXPANSION_SLOTS = 1024, OUT_OF_INDEXES = 0xFFFFFFFF;

export function registerTls(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');

  // The array at 2Ch of the TEB belongs to the static storage of the modules; TlsAlloc has slots of its own
  const slot = (index: number): number => {
    const teb = emu.cpu.fsBase;
    if (index < TLS_SLOTS) return (teb + TEB_TLS_SLOTS + index * 4) >>> 0;
    let more = emu.memory.readU32((teb + TEB_TLS_EXPANSION) >>> 0);
    if (!more) {
      more = emu.allocHeap(TLS_EXPANSION_SLOTS * 4);
      emu.memory.copyFrom(more, new Uint8Array(TLS_EXPANSION_SLOTS * 4));
      emu.memory.writeU32((teb + TEB_TLS_EXPANSION) >>> 0, more);
    }
    return more + (index - TLS_SLOTS) * 4;
  };
  const valid = (index: number): boolean => index < TLS_SLOTS + TLS_EXPANSION_SLOTS;
  let nextTlsIndex = 0;
  kernel32.register('TlsAlloc', 0, () => (valid(nextTlsIndex) ? nextTlsIndex++ : OUT_OF_INDEXES));
  kernel32.register('TlsFree', 1, () => 1);
  kernel32.register('TlsGetValue', 1, () => {
    const index = emu.readArg(0);
    emu.lastError = valid(index) ? 0 : ERROR_INVALID_PARAMETER;
    return valid(index) ? emu.memory.readU32(slot(index)) : 0;
  });
  kernel32.register('TlsSetValue', 2, () => {
    const index = emu.readArg(0);
    if (!valid(index)) { emu.lastError = ERROR_INVALID_PARAMETER; return 0; }
    emu.memory.writeU32(slot(index), emu.readArg(1));
    return 1;
  });

  // Fiber local storage; each thread is one fiber
  let nextFlsIndex = 0;
  const values = new WeakMap<object, Map<number, number>>();
  const ofThread = (): Map<number, number> => {
    const owner = emu.currentThread ?? emu;
    let own = values.get(owner);
    if (!own) values.set(owner, own = new Map());
    return own;
  };
  kernel32.register('FlsAlloc', 1, () => nextFlsIndex++);
  kernel32.register('FlsFree', 1, () => 1);
  kernel32.register('FlsGetValue', 1, () => ofThread().get(emu.readArg(0)) ?? 0);
  kernel32.register('FlsSetValue', 2, () => { ofThread().set(emu.readArg(0), emu.readArg(1)); return 1; });
}
