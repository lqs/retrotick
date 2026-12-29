import type { NeCpu } from '../machine/ne-machine';
import type { Emulator } from '../emulator';

// Win16 TOOLHELP module — system inspection helpers.
// Enumerations report "nothing found" (FALSE).

export function registerWin16Toolhelp(emu: Emulator): void {
  const toolhelp = emu.registerModule16('TOOLHELP');
  const none = () => 0;

  toolhelp.register('GlobalHandleToSel', 2, () => emu.readArg16(0), 50);
  toolhelp.register('GlobalFirst', 6, none, 51);
  toolhelp.register('GlobalNext', 6, none, 52);
  toolhelp.register('GlobalInfo', 4, none, 53);
  toolhelp.register('GlobalEntryHandle', 6, none, 54);
  toolhelp.register('GlobalEntryModule', 8, none, 55);
  toolhelp.register('LocalInfo', 6, none, 56);
  toolhelp.register('LocalFirst', 6, none, 57);
  toolhelp.register('LocalNext', 4, none, 58);
  toolhelp.register('ModuleFirst', 4, none, 59);
  toolhelp.register('ModuleNext', 4, none, 60);
  toolhelp.register('ModuleFindName', 8, none, 61);
  toolhelp.register('ModuleFindHandle', 6, none, 62);
  toolhelp.register('TaskFirst', 4, none, 63);
  toolhelp.register('TaskNext', 4, none, 64);
  toolhelp.register('TaskFindHandle', 6, none, 65);
  toolhelp.register('StackTraceFirst', 6, none, 66);
  toolhelp.register('StackTraceCSIPFirst', 12, none, 67);
  toolhelp.register('StackTraceNext', 4, none, 68);
  toolhelp.register('ClassFirst', 4, none, 69);
  toolhelp.register('ClassNext', 4, none, 70);

  // SystemHeapInfo(SYSHEAPINFO*: dwSize(4), wUserFreePercent(2), wGDIFreePercent(2), hUser(2), hGDI(2))
  toolhelp.register('SystemHeapInfo', 4, () => {
    const lpInfo = emu.readArg16FarPtr(0);
    if (!lpInfo) return 0;
    const FREE_PERCENT = 90; // same figure GetFreeSystemResources reports
    emu.memory.writeU16(lpInfo + 4, FREE_PERCENT);
    emu.memory.writeU16(lpInfo + 6, FREE_PERCENT);
    return 1;
  }, 71);

  toolhelp.register('MemManInfo', 4, none, 72);
  toolhelp.register('NotifyRegister', 8, () => 1, 73);
  toolhelp.register('NotifyUnRegister', 2, () => 1, 74);
  toolhelp.register('InterruptRegister', 6, () => 1, 75);
  toolhelp.register('InterruptUnRegister', 2, () => 1, 76);
  toolhelp.register('TerminateApp', 4, () => {
    emu.exitedNormally = true;
    emu.halted = true;
    return 0;
  }, 77);

  const copyMemory = (toBuffer: boolean): number => {
    const [sel, offset, lpBuffer, count] = emu.readPascalArgs16([2, 4, 4, 4]);
    const base = emu.cpu.segBases.get(sel);
    if (base === undefined || !lpBuffer) return 0;
    const limit = (emu.cpu as NeCpu).segLimits.get(sel) ?? 0xFFFF;
    const n = Math.max(0, Math.min(count, limit + 1 - offset));
    const seg = base + offset, buf = emu.resolveFarPtr(lpBuffer);
    const [src, dst] = toBuffer ? [seg, buf] : [buf, seg];
    for (let i = 0; i < n; i++) emu.memory.writeU8(dst + i, emu.memory.readU8(src + i));
    return n;
  };
  toolhelp.register('MemoryRead', 14, () => copyMemory(true), 78);
  toolhelp.register('MemoryWrite', 14, () => copyMemory(false), 79);

  // TimerCount(TIMERINFO*: dwSize(4), dwmsSinceStart(4), dwmsThisVM(4))
  toolhelp.register('TimerCount', 4, () => {
    const lpTimer = emu.readArg16FarPtr(0);
    if (!lpTimer) return 0;
    const ms = Math.floor(performance.now()) >>> 0;
    emu.memory.writeU32(lpTimer + 4, ms);
    emu.memory.writeU32(lpTimer + 8, ms);
    return 1;
  }, 80);

  toolhelp.register('TaskSetCSIP', 6, none, 81);
  toolhelp.register('TaskGetCSIP', 2, none, 82);
  toolhelp.register('TaskSwitch', 6, none, 83);
}
