import type { Emulator } from '../../emulator';
import { startProgram, type ChildProcessHandle } from '../../start-program';
import type { KernelRuntime } from '../../v86/kernel-runtime';

const CREATE_UNICODE_ENVIRONMENT = 0x400;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_PARTIAL_COPY = 299;
const TEB_PEB = 0x30;
const PEB_SIZE = 0x1000;
const PEB_IMAGE_SUBSYSTEM = 0xB4;
/** WinExec: anything above 31 means success */
const WINEXEC_SUCCESS = 33;

export function registerCreateProcess(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');

  const readEnvironment = (address: number, wide: boolean): Map<string, string> => {
    const variables = new Map<string, string>();
    for (;;) {
      const entry = wide ? emu.memory.readUTF16String(address) : emu.memory.readCString(address);
      if (!entry) return variables;
      let length = 0;
      while (wide ? emu.memory.readU16(address + length * 2) : emu.memory.readU8(address + length)) length++;
      address += (length + 1) * (wide ? 2 : 1);
      const separator = entry.indexOf('=', 1);
      if (separator > 0) variables.set(entry.slice(0, separator).toUpperCase(), entry.slice(separator + 1));
    }
  };

  // CreateProcess(application, commandLine, processSecurity, threadSecurity, inherit, flags, environment,
  //   currentDirectory, startupInfo, processInformation)
  const createProcess = (wide: boolean) => () => {
    const text = (index: number): string => {
      const address = emu.readArg(index);
      if (!address) return '';
      return wide ? emu.memory.readUTF16String(address) : emu.memory.readCString(address);
    };
    const environment = emu.readArg(6);
    return startProgram(emu, {
      application: text(0), commandLine: text(1), currentDirectory: text(7),
      environment: environment ? readEnvironment(environment, (emu.readArg(5) & CREATE_UNICODE_ENVIRONMENT) !== 0) : null,
      processInformation: emu.readArg(9),
    }, 1, 0);
  };
  kernel32.register('CreateProcessA', 10, createProcess(false));
  kernel32.register('CreateProcessW', 10, createProcess(true));

  // ReadProcessMemory(process, address, buffer, size, bytesRead)
  kernel32.register('ReadProcessMemory', 5, () => {
    const [process, address, buffer, size, bytesRead] = [0, 1, 2, 3, 4].map(i => emu.readArg(i));
    const handle = emu.handles.get<Partial<ChildProcessHandle> & { kpid?: number }>(process);
    const other = handle?.kpid === undefined ? null : (emu._v86Runtime as KernelRuntime).procByPid(handle.kpid);
    const source = (other?.emu ?? emu).memory;
    const peb = emu.memory.readU32(emu.cpu.fsBase + TEB_PEB);
    // The memory of a program on an emulator of its own is out of reach, apart from what its file tells
    const remote = handle?.subsystem !== undefined;
    if (remote && (address < peb || address + size > peb + PEB_SIZE)) {
      if (bytesRead) emu.memory.writeU32(bytesRead, 0);
      emu.lastError = ERROR_PARTIAL_COPY;
      return 0;
    }
    for (let i = 0; i < size; i++) emu.memory.writeU8(buffer + i, source.readU8(address + i));
    const field = peb + PEB_IMAGE_SUBSYSTEM - address;
    if (remote && field >= 0 && field + 4 <= size) emu.memory.writeU32(buffer + field, handle!.subsystem!);
    if (bytesRead) emu.memory.writeU32(bytesRead, size);
    return 1;
  });

  // WriteProcessMemory(process, address, buffer, size, bytesWritten)
  kernel32.register('WriteProcessMemory', 5, () => {
    const [process, address, buffer, size, bytesWritten] = [0, 1, 2, 3, 4].map(i => emu.readArg(i));
    const handle = emu.handles.get<Partial<ChildProcessHandle> & { kpid?: number }>(process);
    const other = handle?.kpid === undefined ? null : (emu._v86Runtime as KernelRuntime).procByPid(handle.kpid);
    // The memory of a program on an emulator of its own is out of reach
    if (handle?.subsystem !== undefined) {
      if (bytesWritten) emu.memory.writeU32(bytesWritten, 0);
      emu.lastError = ERROR_PARTIAL_COPY;
      return 0;
    }
    const target = (other?.emu ?? emu).memory;
    for (let i = 0; i < size; i++) target.writeU8(address + i, emu.memory.readU8(buffer + i));
    if (bytesWritten) emu.memory.writeU32(bytesWritten, size);
    return 1;
  });

  // WinExec(lpCmdLine, uCmdShow)
  kernel32.register('WinExec', 2, () => startProgram(emu, {
    application: '', commandLine: emu.memory.readCString(emu.readArg(0)), currentDirectory: '', environment: null, processInformation: 0,
  }, WINEXEC_SUCCESS, ERROR_FILE_NOT_FOUND));
}
