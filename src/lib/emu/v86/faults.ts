// CPU exceptions other than page faults: their ring0 entry stubs, and the
// Win32 exception each one is reported as.

import { PORT_EXC, VEC_PF } from './kconst';

export const EXCEPTION_COUNT = 32;
export const EXCEPTION_STUB_SIZE = 16;

const VEC_DIVIDE = 0, VEC_DEBUG = 1, VEC_BREAKPOINT = 3, VEC_OVERFLOW = 4, VEC_BOUND = 5;
const VEC_INVALID_OPCODE = 6, VEC_GENERAL_PROTECTION = 13, VEC_FPU = 16, VEC_ALIGNMENT = 17;
const VECTORS_WITH_ERROR_CODE = new Set([8, 10, 11, 12, 13, VEC_PF, VEC_ALIGNMENT]);
/** Raised by an instruction (INT3, INTO), so ring3 needs access to the gate */
export const USER_EXCEPTIONS = new Set([VEC_BREAKPOINT, VEC_OVERFLOW]);

const STATUS_DATATYPE_MISALIGNMENT = 0x80000002;
const STATUS_BREAKPOINT = 0x80000003;
const STATUS_SINGLE_STEP = 0x80000004;
const STATUS_ACCESS_VIOLATION = 0xC0000005;
const STATUS_ILLEGAL_INSTRUCTION = 0xC000001D;
const STATUS_ARRAY_BOUNDS_EXCEEDED = 0xC000008C;
const STATUS_FLOAT_INVALID_OPERATION = 0xC0000090;
const STATUS_INTEGER_DIVIDE_BY_ZERO = 0xC0000094;
const STATUS_INTEGER_OVERFLOW = 0xC0000095;
const STATUS_PRIVILEGED_INSTRUCTION = 0xC0000096;

const UNKNOWN_ADDRESS = 0xFFFFFFFF;

/**
 * Entry stubs for all vectors. Each builds the same frame as the page fault stub
 * (a dummy stands in for a missing error code) and passes its vector in AL:
 * [push 0;] pushal; mov al, vector; out PORT_EXC, al; popal; add esp, 4; iret
 */
export function buildExceptionStubs(): Uint8Array {
  const stubs = new Uint8Array(EXCEPTION_COUNT * EXCEPTION_STUB_SIZE);
  for (let vector = 0; vector < EXCEPTION_COUNT; vector++) {
    const errorCode = VECTORS_WITH_ERROR_CODE.has(vector) ? [] : [0x6A, 0x00];
    stubs.set([...errorCode, 0x60, 0xB0, vector, 0xE6, PORT_EXC, 0x61, 0x83, 0xC4, 0x04, 0xCF], vector * EXCEPTION_STUB_SIZE);
  }
  return stubs;
}

export interface Win32Exception {
  code: number;
  params: number[];
  /** Address of the instruction, which for a trap precedes the saved EIP */
  address: number;
  reason: string;
}

const HLT = 0xF4, CLI = 0xFA, STI = 0xFB, TWO_BYTE = 0x0F;
const isPortInstruction = (op: number): boolean =>
  (op >= 0x6C && op <= 0x6F) || (op >= 0xE4 && op <= 0xE7) || (op >= 0xEC && op <= 0xEF);

export function toWin32Exception(vector: number, eip: number, readU8: (addr: number) => number): Win32Exception {
  const make = (code: number, reason: string, params: number[] = [], address = eip): Win32Exception =>
    ({ code, params, address, reason });
  switch (vector) {
    // The CPU does not tell a zero divisor from a quotient that is too large
    case VEC_DIVIDE: return make(STATUS_INTEGER_DIVIDE_BY_ZERO, 'divide error');
    case VEC_DEBUG: return make(STATUS_SINGLE_STEP, 'single step');
    case VEC_BREAKPOINT: return make(STATUS_BREAKPOINT, 'breakpoint', [0], eip - 1);
    case VEC_OVERFLOW: return make(STATUS_INTEGER_OVERFLOW, 'integer overflow', [], eip - 1);
    case VEC_BOUND: return make(STATUS_ARRAY_BOUNDS_EXCEEDED, 'array bounds exceeded');
    case VEC_INVALID_OPCODE: return make(STATUS_ILLEGAL_INSTRUCTION, 'illegal instruction');
    case VEC_FPU: return make(STATUS_FLOAT_INVALID_OPERATION, 'floating-point error', [0]);
    case VEC_ALIGNMENT: return make(STATUS_DATATYPE_MISALIGNMENT, 'misaligned data');
    case VEC_GENERAL_PROTECTION: {
      const op = readU8(eip);
      if (op === HLT || op === CLI || op === STI || op === TWO_BYTE || isPortInstruction(op)) {
        return make(STATUS_PRIVILEGED_INSTRUCTION, 'privileged instruction');
      }
    }
  }
  return make(STATUS_ACCESS_VIOLATION, `CPU exception ${vector}`, [0, UNKNOWN_ADDRESS]);
}

export function accessViolation(va: number, write: boolean, eip: number, reason: string): Win32Exception {
  return {
    code: STATUS_ACCESS_VIOLATION, params: [write ? 1 : 0, va >>> 0], address: eip,
    reason: `${reason}: ${write ? 'write' : 'read'} VA=0x${va.toString(16)}`,
  };
}
