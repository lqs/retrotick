import type { Emulator } from '../../emulator';
import { emuCompleteThunk } from '../../emu-exec';

export function registerSync(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');

  // Interlocked operations
  kernel32.register('InterlockedIncrement', 1, () => {
    const ptr = emu.readArg(0);
    const val = (emu.memory.readI32(ptr) + 1) | 0;
    emu.memory.writeU32(ptr, val >>> 0);
    return val;
  });

  kernel32.register('InterlockedDecrement', 1, () => {
    const ptr = emu.readArg(0);
    const val = (emu.memory.readI32(ptr) - 1) | 0;
    emu.memory.writeU32(ptr, val >>> 0);
    return val;
  });

  kernel32.register('InterlockedExchange', 2, () => {
    const ptr = emu.readArg(0);
    const newVal = emu.readArg(1);
    const old = emu.memory.readU32(ptr);
    emu.memory.writeU32(ptr, newVal);
    return old;
  });

  kernel32.register('InterlockedExchangeAdd', 2, () => {
    const ptr = emu.readArg(0);
    const old = emu.memory.readU32(ptr);
    emu.memory.writeU32(ptr, (old + emu.readArg(1)) >>> 0);
    return old;
  });

  kernel32.register('InterlockedCompareExchange', 3, () => {
    const ptr = emu.readArg(0);
    const exchange = emu.readArg(1);
    const comparand = emu.readArg(2);
    const old = emu.memory.readU32(ptr);
    if (old === comparand) emu.memory.writeU32(ptr, exchange);
    return old;
  });

  kernel32.register('Sleep', 1, () => {
    const dwMilliseconds = emu.readArg(0);
    if (dwMilliseconds === 0) return 0; // yield — return immediately
    const stackBytes = emu._currentThunkStackBytes;
    emu.waitingForMessage = true;
    setTimeout(emu.captureThreadResume(() => {
      emu.waitingForMessage = false;
      emuCompleteThunk(emu, 0, stackBytes);
      if (emu.running && !emu.halted) {
        requestAnimationFrame(emu.tick);
      }
    }), dwMilliseconds);
    return undefined;
  });

  // FlushInstructionCache(hProcess, lpBaseAddress, dwSize) — no-op for emulator
  kernel32.register('FlushInstructionCache', 3, () => 1);
}
