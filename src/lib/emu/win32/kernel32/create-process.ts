import type { Emulator } from '../../emulator';
import type { KernelRuntime } from '../../v86/kernel-runtime';

const IMAGE_SUBSYSTEM_WINDOWS_CUI = 3;
const CREATE_UNICODE_ENVIRONMENT = 0x400;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_PARTIAL_COPY = 299;
const TEB_PEB = 0x30;
const PEB_SIZE = 0x1000;
const PEB_IMAGE_SUBSYSTEM = 0xB4;
/** WinExec: anything above 31 means success */
const WINEXEC_SUCCESS = 33;
const SYSTEM_DIRECTORIES = ['C:\\WINDOWS\\SYSTEM32', 'C:\\WINDOWS\\SYSTEM', 'C:\\WINDOWS'];

/** A program that another one starts; whoever runs it calls `exited` once it is over */
export interface ChildProcess {
  path: string;
  data: ArrayBuffer;
  args: string;
  currentDrive: string;
  currentDirs: Map<string, string>;
  envVars: Map<string, string>;
  exited: (exitCode: number) => void;
  /** Set by whoever runs it */
  terminate?: () => void;
}

/** What a process handle refers to when the process runs on an emulator of its own */
export interface ChildProcessHandle {
  name: string;
  childExited: boolean;
  childExitCode: number;
  subsystem: number;
  terminate: () => void;
}

interface StartRequest {
  application: string;
  commandLine: string;
  currentDirectory: string;
  environment: Map<string, string> | null;
  processInformation: number;
}

/** Subsystem of a PE file, 0 for anything else */
function subsystemOf(data: ArrayBuffer): number {
  const view = new DataView(data);
  if (data.byteLength < 64) return 0;
  const peOffset = view.getUint32(0x3C, true);
  if (peOffset + 0x5E > data.byteLength || view.getUint32(peOffset, true) !== 0x00004550) return 0;
  return view.getUint16(peOffset + 0x5C, true);
}

/** Program name and arguments; an unquoted name may contain blanks, so there can be several readings */
function splitCommandLine(commandLine: string): { program: string; args: string }[] {
  const line = commandLine.trimStart();
  if (line.startsWith('"')) {
    const end = line.indexOf('"', 1);
    return end < 0 ? [{ program: line.slice(1), args: '' }] : [{ program: line.slice(1, end), args: line.slice(end + 1).trimStart() }];
  }
  const readings = [...line.matchAll(/[ \t]+|$/g)].map(m => ({ program: line.slice(0, m.index), args: line.slice(m.index).trimStart() }));
  return readings.filter(r => r.program);
}

export function registerCreateProcess(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');

  const findProgram = (path: string) => {
    const resolved = emu.resolvePath(path);
    const file = emu.fs.findFile(resolved, emu.additionalFiles);
    if (file) return { path: resolved, file };
    // The program that is running can start itself, wherever its file came from
    return resolved.toLowerCase() === emu.exePath.toLowerCase() && emu._arrayBuffer ? { path: resolved, file: null } : null;
  };
  const searchProgram = (name: string) => {
    const base = name.slice(Math.max(name.lastIndexOf('\\'), name.lastIndexOf('/')) + 1);
    const program = base.includes('.') ? name : name + '.exe';
    if (base !== name) return findProgram(program);
    const directories = [
      emu.exePath.slice(0, emu.exePath.lastIndexOf('\\')), emu.resolvePath('.'), ...SYSTEM_DIRECTORIES,
      ...(emu.envVars.get('PATH') ?? '').split(';').filter(Boolean),
    ];
    for (const directory of directories) {
      const found = findProgram(`${directory.replace(/\\$/, '')}\\${program}`);
      if (found) return found;
    }
    return null;
  };
  const locate = ({ application, commandLine }: StartRequest) => {
    const readings = splitCommandLine(commandLine);
    if (application) {
      const found = findProgram(application);
      return found && { ...found, args: readings[0]?.args ?? '' };
    }
    for (const { program, args } of readings) {
      const found = searchProgram(program);
      if (found) return { ...found, args };
    }
    return null;
  };

  /** Run the program and give the ids that go into PROCESS_INFORMATION */
  const launch = (data: ArrayBuffer, path: string, args: string, request: StartRequest) => {
    const currentDirs = new Map(emu.currentDirs);
    let currentDrive = emu.currentDrive;
    if (request.currentDirectory) {
      const directory = emu.resolvePath(request.currentDirectory);
      currentDrive = directory[0].toUpperCase();
      currentDirs.set(currentDrive, directory.length > 3 ? directory.replace(/\\$/, '') : directory);
    }
    const envVars = request.environment ?? new Map(emu.envVars);

    const subsystem = subsystemOf(data);
    const attached = emu.isConsole && subsystem === IMAGE_SUBSYSTEM_WINDOWS_CUI && emu.onCreateChildConsole;
    const run = attached || emu.onCreateProcess;
    if (!run) {
      const child = (emu._v86Runtime as KernelRuntime).spawn(data, path, args, emu.pid || 0);
      if (!child) return null;
      Object.assign(child.emu, { currentDrive, currentDirs, envVars });
      return { handle: { kpid: child.pid, name: path }, pid: child.pid };
    }
    const handle: ChildProcessHandle = { name: path, childExited: false, childExitCode: 0, subsystem, terminate: () => child.terminate?.() };
    const child: ChildProcess = {
      path, data, args, currentDrive, currentDirs, envVars,
      exited: exitCode => {
        if (handle.childExited) return;
        handle.childExited = true;
        handle.childExitCode = exitCode;
        emu._waitObjectsChanged?.();
      },
    };
    run(child);
    return { handle, pid: emu.nextChildPid += 4 };
  };

  const start = (request: StartRequest, succeeded: number, failed: number): number | undefined => {
    const program = locate(request);
    const finish = (data: ArrayBuffer | null | undefined): number => {
      const child = program && data ? launch(data, program.path, program.args, request) : null;
      if (!child) {
        console.log(`[CreateProcess] cannot start "${request.application || request.commandLine}"`);
        emu.lastError = ERROR_FILE_NOT_FOUND;
        return failed;
      }
      console.log(`[CreateProcess] ${program!.path} ${program!.args}`);
      if (request.processInformation) {
        const info = [emu.handles.alloc('process', child.handle), emu.handles.alloc('thread', child.handle), child.pid, child.pid + 1];
        info.forEach((value, i) => emu.memory.writeU32(request.processInformation + i * 4, value));
      }
      return succeeded;
    };
    if (!program) return finish(null);
    if (!program.file) return finish(emu._arrayBuffer);
    if (program.file.source === 'additional') return finish(emu.additionalFiles.get(program.file.name));
    const complete = emu.suspendCall();
    emu.fs.fetchFileData(program.file, emu.additionalFiles, program.path)
      .catch(() => null).then(data => complete(() => finish(data)));
    return undefined;
  };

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
    return start({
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
  kernel32.register('WinExec', 2, () => start({
    application: '', commandLine: emu.memory.readCString(emu.readArg(0)), currentDirectory: '', environment: null, processInformation: 0,
  }, WINEXEC_SUCCESS, ERROR_FILE_NOT_FOUND));
}
