import { builtinHandle } from './load-library';
import type { Emulator, Win16Module } from '../../emulator';
import type { KernelState } from './index';
import { libraryHandle } from '../../ne-resources';
import { startProgram } from '../../start-program';

const TASK_STARTED = 33; // anything above 31 means success
const ERROR_FILE_NOT_FOUND = 2;

export function registerKernelModule(kernel: Win16Module, emu: Emulator, state: KernelState): void {
  /** A 16-bit program goes on when the one it started waits for messages */
  const start = (application: string, commandLine: string) => startProgram(emu, {
    application, commandLine: application ? `"${application}" ${commandLine}` : commandLine,
    currentDirectory: '', environment: null, processInformation: 0, whenReady: true,
  }, TASK_STARTED, ERROR_FILE_NOT_FOUND);

  // --- Ordinal 27: GetModuleName(word ptr word) — 8 bytes (word+ptr+word) ---
  kernel.register('GetModuleName', 8, () => 0, 27);

  // --- Ordinal 45: LoadModule(str ptr) — 8 bytes (long+long) ---
  kernel.register('LoadModule', 8, () => { // (program, parameters)
    const [name, parameters] = emu.readPascalArgs16([4, 4]);
    // LOADPARMS: environment, then a far pointer to the command line, whose first byte is its length
    const line = parameters ? emu.resolveFarPtr(emu.memory.readU32(emu.resolveFarPtr(parameters) + 2)) : 0;
    return start(emu.memory.readCString(emu.resolveFarPtr(name)), line ? emu.memory.readBytesMBCS(line + 1, emu.memory.readU8(line)) : '');
  }, 45);

  // --- Ordinal 46: FreeModule(word) — 2 bytes ---
  kernel.register('FreeModule', 2, () => 1, 46);

  // --- Ordinal 47: GetModuleHandle(lpModuleName_ptr) — 4 bytes (segstr) ---
  kernel.register('GetModuleHandle', 4, () => {
    const lpName = emu.readArg16DWord(0);
    if (!lpName) return 0;
    const addr = emu.resolveFarPtr(lpName);
    const name = addr ? emu.memory.readCString(addr).toUpperCase() : '';
    // Check known modules
    const handle = state.moduleHandles.get(name);
    if (handle !== undefined) return handle;
    // Strip extension and try again
    const baseName = name.replace(/\.\w+$/, '');
    const h2 = state.moduleHandles.get(baseName);
    if (h2 !== undefined) return h2;
    const library = emu.ne?.libraries.get(baseName.slice(baseName.lastIndexOf('\\') + 1));
    if (library) return libraryHandle(library);
    return builtinHandle(emu, baseName.slice(baseName.lastIndexOf('\\') + 1));
  }, 47);

  // --- Ordinal 48: GetModuleUsage(hModule) — 2 bytes (word) ---
  kernel.register('GetModuleUsage', 2, () => 1, 48);

  // --- Ordinal 49: GetModuleFileName(hModule, lpFilename, nSize) — 8 bytes (word+ptr+s_word) ---
  kernel.register('GetModuleFileName', 8, () => {
    const [hModule, lpFilename, nSize] = emu.readPascalArgs16([2, 4, 2]);
    const library = emu.neDllResources.find(({ instance }) => instance === hModule);
    const name = emu.shortPath(library?.path ?? emu.exePath);
    const buf = emu.resolveFarPtr(lpFilename);
    // The segment of the buffer is left in DX, and the start-up code of some programs counts on it
    return ((lpFilename & 0xFFFF0000) | emu.memory.writeAnsi(buf, name, nSize)) >>> 0;
  }, 49);

  // --- Ordinal 51: MakeProcInstance(lpProc_segptr, hInstance) — 6 bytes (segptr+word) ---
  kernel.register('MakeProcInstance', 6, () => {
    const [lpProc] = emu.readPascalArgs16([4, 2]);
    return lpProc;
  }, 51);

  // --- Ordinal 52: FreeProcInstance(lpProc_segptr) — 4 bytes (segptr) ---
  kernel.register('FreeProcInstance', 4, () => 0, 52);

  // --- Ordinal 53: CallProcInstance — 4 bytes, return arg ---
  kernel.register('CallProcInstance', 4, () => emu.readArg16DWord(0), 53);

  // --- Ordinal 54: GetInstanceData(hInstance, pData, nCount) — 6 bytes (word+word+word) ---
  kernel.register('GetInstanceData', 6, () => 0, 54);

  // --- Ordinal 93: GetCodeHandle(lpProc) — 4 bytes (segptr) ---
  kernel.register('GetCodeHandle', 4, () => {
    const lpProc = emu.readArg16DWord(0);
    return (lpProc >>> 16) & 0xFFFF;
  }, 93);

  // --- Ordinal 94: DefineHandleTable(wOffset) — 2 bytes (word) ---
  kernel.register('DefineHandleTable', 2, () => 1, 94);

  // --- Ordinal 133: GetExePtr(word) — 2 bytes ---
  kernel.register('GetExePtr', 2, () => emu.readArg16(0), 133);

  // --- Ordinal 166: WinExec(lpCmdLine, uCmdShow) — 6 bytes (str+word) ---
  kernel.register('WinExec', 6, () => {
    const [line] = emu.readPascalArgs16([4, 2]);
    return start('', emu.memory.readCString(emu.resolveFarPtr(line)));
  }, 166);
}
