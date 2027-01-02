import type { Emulator } from './emulator';
import type { FileInfo } from './file-manager';
import { importRegFile } from '../reg-file';
import { scanImportDLLs } from './v86/pe-loader';
import type { KernelRuntime } from './v86/kernel-runtime';

const IMAGE_SUBSYSTEM_WINDOWS_GUI = 2;
const IMAGE_SUBSYSTEM_WINDOWS_CUI = 3;
const ERROR_FILE_NOT_FOUND = 2;
const SYSTEM_DIRECTORIES = ['C:\\WINDOWS\\SYSTEM32', 'C:\\WINDOWS\\SYSTEM', 'C:\\WINDOWS'];
/** Longest time that a program waits for one it started to get ready */
const READY_LIMIT_MS = 30_000;
const NO_FILES = new Map<string, ArrayBuffer>();

/** A program that another one starts; whoever runs it calls `exited` once it is over */
export interface ChildProcess {
  path: string;
  data: ArrayBuffer;
  args: string;
  pid: number;
  currentDrive: string;
  currentDirs: Map<string, string>;
  /** Temporary files, which all programs share */
  memoryFiles: Emulator['fs']['externalFiles'];
  envVars: Map<string, string>;
  /** The libraries it needs from the start */
  libraries: Map<string, ArrayBuffer>;
  exited: (exitCode: number) => void;
  /** To be called when it waits for messages for the first time */
  ready: () => void;
  /** Set by whoever runs it */
  terminate?: () => void;
}

/** What a process handle refers to when the process runs on an emulator of its own */
export interface ChildProcessHandle {
  name: string;
  processId: number;
  childExited: boolean;
  childExitCode: number;
  subsystem: number;
  /** Settled when it waits for messages, or has ended */
  ready: Promise<void>;
  terminate: () => void;
}

export interface StartRequest {
  application: string;
  commandLine: string;
  currentDirectory: string;
  environment: Map<string, string> | null;
  processInformation: number;
  /** Go on only when the program has its first window and waits for messages, or has ended */
  whenReady?: boolean;
}

/** Subsystem of a PE file, 0 for anything else */
function subsystemOf(data: ArrayBuffer): number {
  const view = new DataView(data);
  if (data.byteLength < 64) return 0;
  const peOffset = view.getUint32(0x3C, true);
  if (peOffset + 0x5E > data.byteLength || view.getUint32(peOffset, true) !== 0x00004550) return 0;
  return view.getUint16(peOffset + 0x5C, true);
}

/** A program for 16-bit Windows */
function isNewExecutable(data: ArrayBuffer): boolean {
  const view = new DataView(data);
  if (data.byteLength < 64) return false;
  const offset = view.getUint32(0x3C, true);
  return offset + 2 <= data.byteLength && view.getUint16(offset, true) === 0x454E; // NE
}

const bufferOf = (data: Uint8Array) => (data.length === data.buffer.byteLength ? data.buffer : data.slice().buffer) as ArrayBuffer;

/** The libraries in a folder that a program there imports, and those that still have to be fetched */
function librariesOf(emu: Emulator, program: Uint8Array, folder: string) {
  const libraries = new Map<string, ArrayBuffer>(), missing: { file: FileInfo; path: string }[] = [], seen = new Set<string>();
  const add = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    const path = folder + name, file = emu.fs.findFile(path, NO_FILES);
    if (!file || file.source === 'system') return;
    const data = emu.fs.loadedData(file, NO_FILES, path);
    if (!data) { missing.push({ file, path }); return; }
    libraries.set(path, bufferOf(data));
    scanImportDLLs(bufferOf(data)).forEach(add);
  };
  if (isNewExecutable(bufferOf(program))) {
    for (const { name } of emu.fs.getVirtualDirListing(folder + '*.DLL', NO_FILES)) add(name.toUpperCase());
  } else {
    scanImportDLLs(bufferOf(program)).forEach(add);
  }
  return { libraries, missing };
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

/** Find a program and start it. This is the last step of an API handler, which returns the function's result. */
export function startProgram(emu: Emulator, request: StartRequest, succeeded: number, failed: number): number | undefined {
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
  const launch = (data: ArrayBuffer, path: string, args: string, libraries: Map<string, ArrayBuffer>) => {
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
      child.emu.fs.externalFiles = emu.fs.externalFiles;
      return { handle: { kpid: child.pid, name: path }, pid: child.pid, ready: Promise.resolve() };
    }
    let settle = () => {};
    const ready = new Promise<void>(resolve => { settle = resolve; });
    const pid = emu.processRegistry?.reserve() ?? (emu.nextChildPid += 4);
    const handle: ChildProcessHandle = { ready, name: path, processId: pid, childExited: false, childExitCode: 0, subsystem, terminate: () => child.terminate?.() };
    const child: ChildProcess = {
      path, data, args, pid, currentDrive, currentDirs, envVars, libraries, memoryFiles: emu.fs.externalFiles, ready: settle,
      exited: exitCode => {
        if (handle.childExited) return;
        handle.childExited = true;
        handle.childExitCode = exitCode;
        settle();
        emu._waitObjectsChanged?.();
      },
    };
    run(child);
    // Only programs with windows get ready
    const hasWindows = subsystem === IMAGE_SUBSYSTEM_WINDOWS_GUI || isNewExecutable(data);
    return { handle, pid, ready: hasWindows ? ready : Promise.resolve() };
  };

  const fillProcessInformation = (request: StartRequest, handle: object, pid: number) => {
    if (!request.processInformation) return;
    const info = [emu.handles.alloc('process', handle), emu.handles.alloc('thread', handle), pid, pid + 1];
    info.forEach((value, i) => emu.memory.writeU32(request.processInformation + i * 4, value));
  };

  /** The files that "regedit [/s] <file>..." merges, or null for another program */
  const regeditFiles = ({ application, commandLine }: StartRequest): string[] | null => {
    const { program, args } = splitCommandLine(commandLine)[0] ?? { program: '', args: '' };
    if (!/(^|\\)regedit(\.exe)?$/i.test(application || program)) return null;
    return [...args.matchAll(/"([^"]+)"|(\S+)/g)].map(match => match[1] ?? match[2]).filter(name => !/^[/-]/.test(name));
  };
  const mergeIntoRegistry = (files: string[], request: StartRequest, succeeded: number): undefined => {
    const complete = emu.suspendCall();
    const load = async (name: string) => {
      const path = emu.resolvePath(name), file = emu.fs.findFile(path, emu.additionalFiles);
      const data = file && await emu.fs.fetchFileData(file, emu.additionalFiles, path).catch(() => null);
      if (data && emu.registryStore) importRegFile(emu.registryStore, data);
    };
    void files.reduce((before, name) => before.then(() => load(name)), Promise.resolve()).then(() => complete(() => {
      fillProcessInformation(request, { name: 'regedit.exe', processId: 0, childExited: true, childExitCode: 0, subsystem: 0, ready: Promise.resolve(), terminate: () => {} }, emu.nextChildPid += 4);
      return succeeded;
    }));
  };

  const program = locate(request);
  if (!program) {
    const files = regeditFiles(request);
    if (files) return mergeIntoRegistry(files, request, succeeded);
  }
  const run = (data: ArrayBuffer | null, libraries: Map<string, ArrayBuffer>) => {
    const child = program && data ? launch(data, program.path, program.args, libraries) : null;
    if (!child) {
      console.log(`[CreateProcess] cannot start "${request.application || request.commandLine}"`);
      emu.lastError = ERROR_FILE_NOT_FOUND;
      return null;
    }
    console.log(`[CreateProcess] ${program!.path} ${program!.args}`);
    fillProcessInformation(request, child.handle, child.pid);
    return child;
  };
  if (!program) { run(null, new Map()); return failed; }
  // Files that came together with the running program are not in any folder
  const bundled = !program.file || program.file.source === 'additional' ? emu.additionalFiles : null;
  const loaded = program.file ? emu.fs.loadedData(program.file, emu.additionalFiles, program.path) : new Uint8Array(emu._arrayBuffer!);
  const folder = program.path.replace(/[^\\]*$/, '');
  const ready = loaded && !request.whenReady ? librariesOf(emu, loaded, folder) : null;
  if (loaded && (bundled || ready?.missing.length === 0)) return run(bufferOf(loaded), bundled ?? ready!.libraries) ? succeeded : failed;

  const complete = emu.suspendCall();
  void (async () => {
    const data = loaded ? bufferOf(loaded) : await emu.fs.fetchFileData(program.file!, emu.additionalFiles, program.path).catch(() => null);
    let needed = bundled || !data ? { libraries: bundled ?? new Map(), missing: [] } : librariesOf(emu, new Uint8Array(data), folder);
    // Each library fetched may need others in turn
    const tried = new Set<string>();
    for (;;) {
      const next = needed.missing.filter(({ path }) => !tried.has(path));
      if (!next.length) break;
      await Promise.all(next.map(({ file, path }) => {
        tried.add(path);
        return emu.fs.fetchFileData(file, NO_FILES, path).catch(() => null);
      }));
      needed = librariesOf(emu, new Uint8Array(data!), folder);
    }
    const start = () => run(data, needed.libraries);
    if (!request.whenReady) { complete(() => (start() ? succeeded : failed)); return; }
    const child = start();
    if (child) await Promise.race([child.ready, new Promise(resolve => setTimeout(resolve, READY_LIMIT_MS))]);
    complete(() => (child ? succeeded : failed));
  })();
  return undefined;
}
