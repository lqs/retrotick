import type { Emulator, Win16Module } from '../../emulator';
import type { KernelState } from './index';
import { PSP_COMMAND_LINE, getProgramSegmentPrefix } from './psp';

const DEFAULT_STACK_SIZE = 0x1000;

export function registerKernelTask(kernel: Win16Module, emu: Emulator, state: KernelState): void {
  // --- Ordinal 29: Yield() — 0 bytes ---
  kernel.register('Yield', 0, () => 0, 29);

  // --- Ordinal 30: WaitEvent(hTask) — 2 bytes (word) ---
  kernel.register('WaitEvent', 2, () => 0, 30);

  // --- Ordinal 31: PostEvent(word) — 2 bytes (word) ---
  kernel.register('PostEvent', 2, () => 0, 31);

  // --- Ordinal 32: SetPriority(word s_word) — 4 bytes ---
  kernel.register('SetPriority', 4, () => 0, 32);

  // --- Ordinal 33: LockCurrentTask(word) — 2 bytes ---
  kernel.register('LockCurrentTask', 2, () => 0, 33);

  // --- Ordinal 34: SetTaskQueue(hTask, hQueue) — 4 bytes (word+word) ---
  kernel.register('SetTaskQueue', 4, () => {
    const [hTask, hQueue] = emu.readPascalArgs16([2, 2]);
    return hQueue;
  }, 34);

  // --- Ordinal 35: GetTaskQueue(word) — 2 bytes ---
  kernel.register('GetTaskQueue', 2, () => 0, 35);

  // --- Ordinal 36: GetCurrentTask() — 0 bytes ---
  kernel.register('GetCurrentTask', 0, () => 1, 36);

  // --- Ordinal 37: GetCurrentPDB() — 0 bytes ---
  kernel.register('GetCurrentPDB', 0, () => getProgramSegmentPrefix(emu, state), 37);

  // --- Ordinal 38: SetTaskSignalProc(word segptr) — 6 bytes (word+long) ---
  kernel.register('SetTaskSignalProc', 6, () => 0, 38);

  // --- Ordinal 91: InitTask() — 0 bytes, register-based ---
  kernel.register('InitTask', 0, () => {
    const SW_SHOWNORMAL = 1;
    const SUCCESS = 1;
    const ds = emu.cpu.ds, heapSize = emu.cpu.getReg16(1);
    // A program that has made its data segment larger wants the heap at the end of it
    const segmentSize = state.globalHandleToSize.get(ds);
    if (segmentSize && heapSize) emu.localHeaps.init(ds, segmentSize - heapSize);
    emu.cpu.setReg16(1, emu.ne?.stackSize || DEFAULT_STACK_SIZE); // CX = stack size
    emu.cpu.setReg16(7, ds);      // DI = hInstance
    emu.cpu.setReg16(6, 0);       // SI = hPrevInstance
    emu.cpu.es = getProgramSegmentPrefix(emu, state);
    emu.cpu.setReg16(3, PSP_COMMAND_LINE + 1); // ES:BX = command line
    // Return DWORD: DX:AX where AX=success, DX=nCmdShow
    // emuCompleteThunk16 sets AX=low word, DX=high word
    return (SW_SHOWNORMAL << 16) | SUCCESS;
  }, 91);

  // --- Ordinal 117: OldYield() — 0 bytes ---
  kernel.register('OldYield', 0, () => 0, 117);

  // --- Ordinal 118: GetTaskQueueDS() — 0 bytes ---
  kernel.register('GetTaskQueueDS', 0, () => emu.cpu.ds, 118);

  // --- Ordinal 119: GetTaskQueueES() — 0 bytes ---
  kernel.register('GetTaskQueueES', 0, () => emu.cpu.es, 119);

  // --- Ordinal 122: IsTaskLocked() — 0 bytes ---
  kernel.register('IsTaskLocked', 0, () => 0, 122);

  // --- Ordinal 150: DirectedYield(word) — 2 bytes ---
  kernel.register('DirectedYield', 2, () => 0, 150);

  // --- Ordinal 152: GetNumTasks() — 0 bytes ---
  kernel.register('GetNumTasks', 0, () => 1, 152);

  // --- Ordinal 155: GetTaskDS() — 0 bytes ---
  kernel.register('GetTaskDS', 0, () => emu.cpu.ds, 155);

  // --- Ordinal 320: IsTask(word) — 2 bytes ---
  kernel.register('IsTask', 2, () => 1, 320);
}
