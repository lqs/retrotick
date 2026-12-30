// What the API layers need from a machine. Anything more internal stays on the
// concrete classes and is only used by the corresponding execution driver.

import type { Memory } from './memory';

export interface IMemory {
    readU8(addr: number): number;
    readU16(addr: number): number;
    readU32(addr: number): number;
    readI8(addr: number): number;
    readI16(addr: number): number;
    readI32(addr: number): number;
    writeU8(addr: number, val: number): void;
    writeU16(addr: number, val: number): void;
    writeU32(addr: number, val: number): void;
    writeI16(addr: number, val: number): void;
    writeI32(addr: number, val: number): void;
    readCString(addr: number, maxLength?: number): string;
    cStringLength(addr: number): number;
    writeAnsi(addr: number, text: string, size: number): number;
    writeCString(addr: number, s: string): number;
    readUTF16String(addr: number): string;
    writeUTF16String(addr: number, s: string): void;
    readBytesMBCS(addr: number, count: number): string;
    copyFrom(addr: number, data: Uint8Array): void;
    copyBlock(dst: number, src: number, len: number): void;
    slice(addr: number, length: number): Uint8Array;
}

/** The x86 CPU as the API layers see it; every implementation is a view onto v86. */
export interface X86Cpu {
    readonly reg: Int32Array;             // [EAX, ECX, EDX, EBX, ESP, EBP, ESI, EDI]
    readonly mem: Memory;
    /** Linear address of the current instruction */
    eip: number;
    fsBase: number;
    cs: number; ds: number; es: number; ss: number; fs: number; gs: number;
    readonly use32: boolean;
    readonly realMode: boolean;
    halted: boolean;
    haltReason: string;

    getReg8(i: number): number;
    setReg8(i: number, val: number): void;
    getReg16(i: number): number;
    setReg16(i: number, val: number): void;
    getFlags(): number;
    setFlags(val: number): void;
    getFlag(bit: number): boolean;
    setFlag(bit: number, on: boolean): void;

    push16(val: number): void;
    push32(val: number): void;
    pop16(): number;
    pop32(): number;
    /** Base address of a selector (or real-mode segment) */
    segBase(sel: number): number;
    readonly segBases: Map<number, number>;

    // x87 and SSE operands of C runtime helpers
    fpuReadST0(): number;
    fpuDoPop(): void;
    fpuPushVal(val: number): void;
    readXmmF64(reg: number): number;      // low 64 bits of XMMreg
    writeXmmF64(reg: number, val: number): void;
}
