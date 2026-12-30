import type { X86Cpu as CPU } from '../backend';
import type { Emulator } from '../emulator';
import { encodeMBCS } from '../memory';
import { HIGH_LOAD_SEG, isExePacked, parseMzImage, relocateMzImage, type MzImage } from '../mz-loader';
import { dosResolvePath } from './path';
import { getSyncFileData } from './file';
import { xmsFreeAllForPsp } from './xms';
import {
  ERROR_NOT_ENOUGH_MEMORY, OWNER_FREE, allocateMemory, allocateMemoryAt, freeProgramMemory,
  largestFreeBlock, memoryBlockSize, resizeMemory, setMemoryOwner,
} from './mcb';

// DOS processes: EXEC, overlays, termination and staying resident.

const EAX = 0, EDX = 2, EBX = 3, ESP = 4;
const FLAG_CF = 0x001, FLAG_IF = 0x200;
const INT_SIZE = 2;
const PARAGRAPH = 16;

const ERROR_INVALID_FUNCTION = 1, ERROR_FILE_NOT_FOUND = 2, ERROR_BAD_FORMAT = 11;
const EXEC_RUN = 0, EXEC_OVERLAY = 3;
const EXIT_NORMAL = 0, EXIT_RESIDENT = 3;

const DEFAULT_PSP = 0x100;
const PSP_SIZE = 0x100;
const PSP_PARAS = PSP_SIZE / PARAGRAPH;
const PSP_TOP = 0x02, PSP_TERMINATE = 0x0A, PSP_VECTORS_END = 0x16, PSP_PARENT = 0x16;
const PSP_JFT = 0x18, PSP_JFT_SIZE = 20, PSP_ENVIRONMENT = 0x2C, PSP_JFT_COUNT = 0x32, PSP_JFT_POINTER = 0x34;
const PSP_DOS_CALL = 0x50, PSP_COMMAND_TAIL = 0x80;
const COMMAND_TAIL_SIZE = 0x80;
const INT20_CODE = [0xCD, 0x20];
const DOS_CALL_CODE = [0xCD, 0x21, 0xCB]; // int 21h ; retf
const FIRST_PSP_VECTOR = 0x22; // INT 22h-24h are saved in the PSP
const COM_ENTRY = 0x0100, COM_STACK = 0xFFFE;
const BIOS_SEG = 0xF000;
const VECTOR_COUNT = 256, VECTOR_SIZE = 4, DEFAULT_STUB_SIZE = 5;
const MAX_ENVIRONMENT = 0x8000;

const currentPsp = (emu: Emulator) => emu._dosPSP || DEFAULT_PSP;

function fail(cpu: CPU, error: number): void {
  cpu.setFlag(FLAG_CF, true);
  cpu.setReg16(EAX, error);
}

// --- Termination ---

function halt(cpu: CPU, emu: Emulator, reason: string): void {
  emu.exitedNormally = true;
  emu.halted = true;
  cpu.halted = true;
  cpu.haltReason = reason;
}

/** Go back to the program that called EXEC; false when nobody did */
function returnToParent(cpu: CPU, emu: Emulator, status: number): boolean {
  const parent = emu._dosExecStack.pop();
  if (!parent) return false;
  emu._dosPSP = parent.psp;
  emu._dosDTA = parent.dta;
  emu.currentDrive = parent.currentDrive;
  emu.currentDirs = parent.currentDirs;
  emu._dosExitCode = status;
  cpu.reg.set(parent.regs);
  cpu.cs = parent.cs;
  cpu.ds = parent.ds;
  cpu.es = parent.es;
  cpu.ss = parent.ss;
  cpu.eip = parent.eip;
  cpu.setFlags(parent.flags);
  cpu.setFlag(FLAG_CF, false);
  return true;
}

/** Point vectors that lead into a program's freed memory back at the BIOS */
function dropVectorsInto(cpu: CPU, emu: Emulator, psp: number): void {
  const end = psp + memoryBlockSize(emu, psp);
  for (let vector = 0; vector < VECTOR_COUNT; vector++) {
    const entry = vector * VECTOR_SIZE;
    const segment = cpu.mem.readU16(entry + 2);
    if (segment < psp || segment >= end) continue;
    cpu.mem.writeU32(entry, emu._dosBiosDefaultVectors.get(vector) ?? ((BIOS_SEG << 16) | (vector * DEFAULT_STUB_SIZE)));
  }
}

/** Follow the terminate address of a PSP made by a program's own loader (AH=55h) */
function returnToLoader(cpu: CPU, emu: Emulator, status: number): boolean {
  const psp = currentPsp(emu);
  const ip = cpu.mem.readU16(psp * PARAGRAPH + PSP_TERMINATE);
  const cs = cpu.mem.readU16(psp * PARAGRAPH + PSP_TERMINATE + 2);
  const parent = cpu.mem.readU16(psp * PARAGRAPH + PSP_PARENT);
  if (cs === BIOS_SEG || cs === 0 || parent === psp) return false;
  const saved = emu._dosPspDriveState.get(psp);
  if (saved) {
    emu.currentDrive = saved.drive;
    emu.currentDirs = saved.dirs;
    emu._dosPspDriveState.delete(psp);
  }
  dropVectorsInto(cpu, emu, psp);
  emu._dosPspSavedIVT.delete(psp);
  emu._dosExitCode = status;
  emu._dosPSP = parent;
  cpu.cs = cs;
  cpu.eip = cpu.segBase(cs) + ip;
  return true;
}

/** End the current program and free what it owns */
export function terminateProgram(cpu: CPU, emu: Emulator, exitCode: number): void {
  xmsFreeAllForPsp(emu, currentPsp(emu));
  freeProgramMemory(emu, currentPsp(emu));
  const status = (EXIT_NORMAL << 8) | exitCode;
  if (returnToParent(cpu, emu, status) || returnToLoader(cpu, emu, status)) return;
  halt(cpu, emu, `terminated with code ${exitCode}`);
}

/** End the current program but keep its first `paras` paragraphs and its other memory */
export function stayResident(cpu: CPU, emu: Emulator, exitCode: number, paras: number): void {
  resizeMemory(emu, currentPsp(emu), paras);
  if (returnToParent(cpu, emu, (EXIT_RESIDENT << 8) | exitCode)) return;
  halt(cpu, emu, `resident with code ${exitCode}`);
}

// --- EXEC ---

/** Contents of a program file; 'pending' when the call is repeated once they have arrived */
function readProgram(cpu: CPU, emu: Emulator, path: string): Uint8Array | 'pending' | null {
  const info = emu.fs.findFile(path, emu.additionalFiles);
  const data = info && getSyncFileData(emu.fs, info, emu, path);
  if (data) return data;
  const name = path.slice(path.lastIndexOf('\\') + 1);
  for (const [key, buffer] of emu.additionalFiles) {
    if (key.toUpperCase().split(/[\\/]/).pop() === name) return new Uint8Array(buffer);
  }
  if (!info) return null;

  emu.fs.fetchFileData(info, emu.additionalFiles, path).then(() => {
    if (!emu._dosFileOpenPending) return;
    emu._dosFileOpenPending = false;
    emu.waitingForMessage = false;
    if (emu.running && !emu.halted) setTimeout(emu.tick, 0);
  });
  cpu.eip -= INT_SIZE;
  emu._dosFileOpenPending = true;
  emu.waitingForMessage = true;
  return 'pending';
}

function loadOverlay(cpu: CPU, file: Uint8Array, segment: number, relocation: number): void {
  const mz = parseMzImage(file);
  cpu.mem.copyFrom(segment * PARAGRAPH, mz ? mz.image : file);
  if (mz) relocateMzImage(cpu.mem, mz, segment * PARAGRAPH, relocation);
  cpu.setFlag(FLAG_CF, false);
}

/** Copy of the caller's environment, followed by the path of the new program; 0 without memory */
function createEnvironment(cpu: CPU, emu: Emulator, source: number, path: string): number {
  const from = source * PARAGRAPH;
  let size = 0;
  while (size < MAX_ENVIRONMENT && cpu.mem.readU16(from + size) !== 0) size++;
  const variables = cpu.mem.slice(from, size + 2);
  const suffix = Uint8Array.from([1, 0, ...encodeMBCS(emu.shortPath(path)), 0]);
  const segment = allocateMemory(emu, Math.ceil((variables.length + suffix.length) / PARAGRAPH), currentPsp(emu));
  if (!segment) return 0;
  cpu.mem.copyFrom(segment * PARAGRAPH, variables);
  cpu.mem.copyFrom(segment * PARAGRAPH + variables.length, suffix);
  return segment;
}

/** Allocate memory for a program: all it may use of the largest free block; 0 when too small */
function allocateProgram(emu: Emulator, file: Uint8Array, mz: MzImage | null): { psp: number; paras: number } | null {
  const free = largestFreeBlock(emu);
  let { segment, size } = free;
  const imageParas = PSP_PARAS + Math.ceil((mz ? mz.image : file).length / PARAGRAPH);
  const needed = imageParas + (mz ? mz.minAlloc : 0);
  if (segment < HIGH_LOAD_SEG && isExePacked(file) && segment + size >= HIGH_LOAD_SEG + needed) {
    size -= HIGH_LOAD_SEG - segment;
    segment = HIGH_LOAD_SEG;
  }
  if (!segment || size < needed) return null;
  const paras = Math.min(size, mz ? Math.max(needed, imageParas + mz.maxAlloc) : size);
  allocateMemoryAt(emu, segment, paras, segment);
  return { psp: segment, paras };
}

function writePsp(cpu: CPU, emu: Emulator, psp: number, paras: number, environment: number, commandTail: number): void {
  const { mem } = cpu;
  const base = psp * PARAGRAPH, parent = currentPsp(emu);
  mem.copyFrom(base, new Uint8Array(PSP_SIZE));
  mem.copyFrom(base, Uint8Array.from(INT20_CODE));
  mem.writeU16(base + PSP_TOP, psp + paras);
  for (let at = PSP_TERMINATE, vector = FIRST_PSP_VECTOR; at < PSP_VECTORS_END; at += VECTOR_SIZE, vector++) {
    mem.writeU32(base + at, mem.readU32(vector * VECTOR_SIZE));
  }
  mem.writeU16(base + PSP_TERMINATE, cpu.eip - cpu.segBase(cpu.cs));
  mem.writeU16(base + PSP_TERMINATE + 2, cpu.cs);
  mem.writeU16(base + PSP_PARENT, parent);
  mem.copyFrom(base + PSP_JFT, mem.slice(parent * PARAGRAPH + PSP_JFT, PSP_JFT_SIZE));
  mem.writeU16(base + PSP_JFT_COUNT, PSP_JFT_SIZE);
  mem.writeU16(base + PSP_JFT_POINTER, PSP_JFT);
  mem.writeU16(base + PSP_JFT_POINTER + 2, psp);
  mem.writeU16(base + PSP_ENVIRONMENT, environment);
  mem.copyFrom(base + PSP_DOS_CALL, Uint8Array.from(DOS_CALL_CODE));
  mem.copyFrom(base + PSP_COMMAND_TAIL, mem.slice(commandTail, COMMAND_TAIL_SIZE));
}

function runProgram(cpu: CPU, emu: Emulator, path: string, file: Uint8Array, params: number): void {
  const mz = parseMzImage(file);
  if (!mz && file.length > 0x10000 - PSP_SIZE) { fail(cpu, ERROR_BAD_FORMAT); return; }

  const parent = currentPsp(emu);
  const callerEnvironment = cpu.mem.readU16(params) || cpu.mem.readU16(parent * PARAGRAPH + PSP_ENVIRONMENT);
  const commandTail = cpu.mem.readU16(params + 4) * PARAGRAPH + cpu.mem.readU16(params + 2);
  const environment = createEnvironment(cpu, emu, callerEnvironment, path);
  const memory = environment ? allocateProgram(emu, file, mz) : null;
  if (!memory) {
    if (environment) setMemoryOwner(emu, environment, OWNER_FREE);
    fail(cpu, ERROR_NOT_ENOUGH_MEMORY);
    return;
  }
  const { psp, paras } = memory;
  setMemoryOwner(emu, environment, psp);
  writePsp(cpu, emu, psp, paras, environment, commandTail);

  emu._dosExecStack.push({
    regs: new Int32Array(cpu.reg),
    cs: cpu.cs, ds: cpu.ds, es: cpu.es, ss: cpu.ss,
    eip: cpu.eip, flags: cpu.getFlags(),
    psp: parent, dta: emu._dosDTA,
    currentDrive: emu.currentDrive, currentDirs: new Map(emu.currentDirs),
  });

  const segment = psp + PSP_PARAS;
  cpu.mem.copyFrom(segment * PARAGRAPH, mz ? mz.image : file);
  if (mz) relocateMzImage(cpu.mem, mz, segment * PARAGRAPH, segment);
  const cs = mz ? (mz.cs + segment) & 0xFFFF : psp;
  emu._dosPSP = psp;
  emu._dosDTA = psp * PARAGRAPH + PSP_COMMAND_TAIL;
  cpu.cs = cs;
  cpu.ds = psp;
  cpu.es = psp;
  cpu.ss = mz ? (mz.ss + segment) & 0xFFFF : psp;
  cpu.eip = cpu.segBase(cs) + (mz ? mz.ip : COM_ENTRY);
  cpu.reg[ESP] = mz ? mz.sp : COM_STACK;
  cpu.setReg16(EAX, 0);
  cpu.setFlags(cpu.getFlags() | FLAG_IF);
  cpu.setFlag(FLAG_CF, false);
  if (!mz) cpu.mem.writeU16(cpu.segBase(psp) + COM_STACK, 0); // RET ends the program
  console.log(`[DOS] EXEC ${path} PSP=${psp.toString(16)}`);
}

/** INT 21h AH=4Bh: DS:DX = program, ES:BX = parameter block */
export function execProgram(cpu: CPU, emu: Emulator): void {
  const mode = cpu.reg[EAX] & 0xFF;
  if (mode !== EXEC_RUN && mode !== EXEC_OVERLAY) {
    console.warn(`[DOS] EXEC mode ${mode} not supported`);
    fail(cpu, ERROR_INVALID_FUNCTION);
    return;
  }
  const path = dosResolvePath(emu, cpu.mem.readCString(cpu.segBase(cpu.ds) + cpu.getReg16(EDX)));
  const file = readProgram(cpu, emu, path);
  if (file === 'pending') return;
  if (!file) { fail(cpu, ERROR_FILE_NOT_FOUND); return; }
  const params = cpu.segBase(cpu.es) + cpu.getReg16(EBX);
  if (mode === EXEC_OVERLAY) loadOverlay(cpu, file, cpu.mem.readU16(params), cpu.mem.readU16(params + 2));
  else runProgram(cpu, emu, path, file, params);
}
