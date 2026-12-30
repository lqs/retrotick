// IMemory / ICpu adapters for the v86 Windows kernel backend.
//
// Unlike the legacy adapters.ts (which assumed a single global VM with the low
// 16 MB identity-mapped), these translate every access through the CURRENTLY
// running process's AddressSpace, and lazily commit unmapped user pages so JS
// handlers and ring3 guest code share one consistent address space. A 1-entry
// page-translation cache (invalidated on CR3 switch / TLB flush) recovers most
// of the lost identity fast-path performance.

import type { IMemory, X86Cpu } from '../backend';
import type { Memory } from '../memory';
import { RegisterFile } from '../machine/register-file';
import { decodeMBCS, encodeMBCS, fitMBCS } from '../memory';
import type { V86Instance, V86Cpu as V86CpuRaw } from './types';
import type { AddressSpace } from './addrspace';
import { PAGE_SIZE, PAGE_MASK } from './kconst';
import { f64ToF80 } from './fpu80';

// Scratch view for XMM f64 <-> i32 pair conversion.
const XMM_DV = new DataView(new ArrayBuffer(8));

/** Host the adapters talk to: the live v86 instance/cpu and a thunk returning
 *  the currently scheduled process's address space. */
export interface KernelMemHost {
    emu: V86Instance;
    cpu: V86CpuRaw;
    readonly currentAS: AddressSpace;
    readonly memory: KernelMemory;
}

export class KernelMemory implements IMemory {
    private mem8!: Uint8Array;
    private memDv!: DataView;
    private byteOffset = 0;
    private byteLength = 0;

    // 1-entry translation cache.
    private cacheVPage = -1;
    private cachePhysBase = 0;
    private cacheAS: AddressSpace | null = null;

    constructor(private host: KernelMemHost) {
        const cpu = host.cpu as unknown as { mem8: Uint8Array };
        this.byteOffset = cpu.mem8.byteOffset;
        this.byteLength = cpu.mem8.byteLength;
        this.refreshViews();
    }

    private refreshViews(): void {
        const cpu = this.host.cpu as unknown as { wasm_memory: WebAssembly.Memory };
        const buf = cpu.wasm_memory.buffer;
        this.mem8 = new Uint8Array(buf, this.byteOffset, this.byteLength);
        this.memDv = new DataView(buf, this.byteOffset, this.byteLength);
    }
    private ensureFresh(): void {
        const cpu = this.host.cpu as unknown as { wasm_memory: WebAssembly.Memory };
        if (this.mem8.buffer !== cpu.wasm_memory.buffer) this.refreshViews();
    }

    /** Invalidate the page cache (call on CR3 switch / TLB flush / unmap). */
    invalidate(): void { this.cacheVPage = -1; this.cacheAS = null; }

    /** VA → physical offset into mem8, lazily committing user pages. */
    private phys(va: number): number {
        const vpage = va & ~PAGE_MASK;
        const as = this.host.currentAS;
        if (vpage === this.cacheVPage && as === this.cacheAS) {
            return this.cachePhysBase + (va & PAGE_MASK);
        }
        let pa = as.translate(va);
        if (pa < 0) pa = as.ensureMapped(va); // M2: commit-on-touch
        const base = pa & ~PAGE_MASK;
        this.cacheVPage = vpage; this.cachePhysBase = base; this.cacheAS = as;
        return base + (va & PAGE_MASK);
    }

    // A multi-byte access straddles a page boundary when its last byte lands in
    // the next 4 KiB page. Consecutive virtual pages are NOT physically
    // contiguous, so a DataView read/write at phys(a) would run off into the
    // wrong physical page. In that (rare) case, go byte-by-byte through phys().
    private straddles(a: number, len: number): boolean { return (a & PAGE_MASK) > PAGE_SIZE - len; }

    readU8(a: number): number { this.ensureFresh(); return this.mem8[this.phys(a >>> 0)]; }
    readU16(a: number): number {
        this.ensureFresh(); a = a >>> 0;
        if (!this.straddles(a, 2)) return this.memDv.getUint16(this.phys(a), true);
        return this.mem8[this.phys(a)] | (this.mem8[this.phys(a + 1)] << 8);
    }
    readU32(a: number): number {
        this.ensureFresh(); a = a >>> 0;
        if (!this.straddles(a, 4)) return this.memDv.getUint32(this.phys(a), true);
        return (this.mem8[this.phys(a)] | (this.mem8[this.phys(a + 1)] << 8) | (this.mem8[this.phys(a + 2)] << 16) | (this.mem8[this.phys(a + 3)] << 24)) >>> 0;
    }
    readI8(a: number): number { this.ensureFresh(); return this.memDv.getInt8(this.phys(a >>> 0)); }
    readI16(a: number): number { return (this.readU16(a) << 16) >> 16; }
    readI32(a: number): number { return this.readU32(a) | 0; }

    writeU8(a: number, v: number): void { this.ensureFresh(); this.mem8[this.phys(a >>> 0)] = v; }
    writeU16(a: number, v: number): void {
        this.ensureFresh(); a = a >>> 0;
        if (!this.straddles(a, 2)) { this.memDv.setUint16(this.phys(a), v, true); return; }
        this.mem8[this.phys(a)] = v & 0xFF; this.mem8[this.phys(a + 1)] = (v >>> 8) & 0xFF;
    }
    writeU32(a: number, v: number): void {
        this.ensureFresh(); a = a >>> 0;
        if (!this.straddles(a, 4)) { this.memDv.setUint32(this.phys(a), v, true); return; }
        this.mem8[this.phys(a)] = v & 0xFF; this.mem8[this.phys(a + 1)] = (v >>> 8) & 0xFF;
        this.mem8[this.phys(a + 2)] = (v >>> 16) & 0xFF; this.mem8[this.phys(a + 3)] = (v >>> 24) & 0xFF;
    }
    writeI16(a: number, v: number): void { this.writeU16(a, v); }
    writeI32(a: number, v: number): void { this.writeU32(a, v); }

    /** Walk a VA range page by page (committing each), invoking `fn(physBase, vaPage, inPage, chunk)`. */
    private walk(va: number, len: number, fn: (pa: number, n: number, off: number) => void): void {
        this.ensureFresh();
        let off = 0;
        while (off < len) {
            const inPage = (va + off) & PAGE_MASK;
            const chunk = Math.min(PAGE_SIZE - inPage, len - off);
            fn(this.phys(va + off), chunk, off);
            off += chunk;
        }
    }

    readCString(addr: number, maxLength = 0x10000): string {
        this.ensureFresh();
        const bytes: number[] = [];
        for (let i = 0; i < maxLength; i++) {
            const ch = this.mem8[this.phys((addr + i) >>> 0)];
            if (ch === 0) break;
            bytes.push(ch);
        }
        return decodeMBCS(new Uint8Array(bytes));
    }
    readBytesMBCS(addr: number, count: number): string {
        const out = new Uint8Array(count);
        this.walk(addr >>> 0, count, (pa, n, off) => out.set(this.mem8.subarray(pa, pa + n), off));
        return decodeMBCS(out);
    }
    writeAnsi(addr: number, text: string, size: number): number {
        if (!addr || size <= 0) return 0;
        const bytes = fitMBCS(text, size - 1), full = new Uint8Array(bytes.length + 1);
        full.set(bytes);
        this.copyFrom(addr, full);
        return bytes.length;
    }
    cStringLength(addr: number): number {
        let length = 0;
        while (this.readU8(addr + length) !== 0) length++;
        return length;
    }
    writeCString(addr: number, s: string): number {
        const bytes = encodeMBCS(s);
        const full = new Uint8Array(bytes.length + 1);
        full.set(bytes);
        this.copyFrom(addr, full);
        return bytes.length;
    }
    readUTF16String(addr: number): string {
        let s = '';
        for (let i = 0; ; i += 2) {
            const ch = this.readU16((addr + i) >>> 0);
            if (ch === 0) break;
            s += String.fromCharCode(ch);
            if (s.length > 0x10000) break;
        }
        return s;
    }
    writeUTF16String(addr: number, s: string): void {
        const buf = new Uint8Array((s.length + 1) * 2);
        for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); buf[i*2] = c & 0xFF; buf[i*2+1] = (c >>> 8) & 0xFF; }
        this.copyFrom(addr, buf);
    }
    copyFrom(addr: number, data: Uint8Array): void {
        this.walk(addr >>> 0, data.length, (pa, n, off) => this.mem8.set(data.subarray(off, off + n), pa));
    }
    fill(addr: number, len: number, val: number): void {
        this.copyFrom(addr, new Uint8Array(len).fill(val));
    }
    copyBlock(dst: number, src: number, len: number): void {
        // Stage through a buffer to stay correct even when src/dst overlap or
        // map to discontiguous physical pages.
        const buf = this.slice(src, len);
        this.copyFrom(dst, buf);
    }
    slice(addr: number, length: number): Uint8Array {
        const out = new Uint8Array(length);
        this.walk(addr >>> 0, length, (pa, n, off) => out.set(this.mem8.subarray(pa, pa + n), off));
        return out;
    }
}

export class KernelCpu extends RegisterFile implements X86Cpu {
    constructor(private host: KernelMemHost) { super(); }
    get reg(): Int32Array { return this.host.cpu.reg32; }

    get eip(): number { return this.host.cpu.instruction_pointer[0] >>> 0; }
    set eip(v: number) { this.host.cpu.instruction_pointer[0] = v | 0; }
    get fsBase(): number { return this.host.cpu.segment_offsets[4] >>> 0; }
    set fsBase(v: number) { this.host.cpu.segment_offsets[4] = v | 0; }

    halted = false;
    haltReason = '';

    readonly use32 = true;
    readonly realMode = false;
    readonly segBases = new Map<number, number>();
    get mem(): Memory { return this.host.memory as unknown as Memory; }

    get cs(): number { return this.host.cpu.sreg[1]; }
    set cs(sel: number) { this.host.cpu.sreg[1] = sel; }
    get ds(): number { return this.host.cpu.sreg[3]; }
    set ds(sel: number) { this.host.cpu.sreg[3] = sel; }
    get es(): number { return this.host.cpu.sreg[0]; }
    set es(sel: number) { this.host.cpu.sreg[0] = sel; }
    get ss(): number { return this.host.cpu.sreg[2]; }
    set ss(sel: number) { this.host.cpu.sreg[2] = sel; }
    get fs(): number { return this.host.cpu.sreg[4]; }
    set fs(sel: number) { this.host.cpu.sreg[4] = sel; }
    get gs(): number { return this.host.cpu.sreg[5]; }
    set gs(sel: number) { this.host.cpu.sreg[5] = sel; }

    getFlags(): number { return this.host.cpu.get_eflags() >>> 0; }
    setFlags(val: number): void {
        const cpu = this.host.cpu;
        cpu.flags[0] = val | 2;
        cpu.flags_changed[0] = 0;
    }

    // Real x87 stack access (v86 owns the hardware FPU). _ftol / _CIxxx use
    // these so the FPU TOP pointer stays balanced across CRT thunk calls.
    fpuReadST0(): number { return this.host.cpu.fpu_get_sti_f64(0); }
    fpuDoPop(): void {
        const cpu = this.host.cpu;
        const top = cpu.fpu_stack_ptr[0] & 7;
        cpu.fpu_stack_empty[0] |= (1 << top);
        cpu.fpu_stack_ptr[0] = (top + 1) & 7;
    }
    fpuPushVal(v: number): void {
        const cpu = this.host.cpu;
        const top = (cpu.fpu_stack_ptr[0] - 1) & 7;
        const { mantissa, signExp } = f64ToF80(v);
        // fpu_st: 4 i32 per slot.
        cpu.fpu_st[top * 4 + 0] = Number(mantissa & 0xFFFFFFFFn) | 0;
        cpu.fpu_st[top * 4 + 1] = Number((mantissa >> 32n) & 0xFFFFFFFFn) | 0;
        cpu.fpu_st[top * 4 + 2] = signExp | 0;
        cpu.fpu_stack_empty[0] &= ~(1 << top);
        cpu.fpu_stack_ptr[0] = top;
    }

    // XMM low-double access via v86's hardware reg_xmm32s (4 i32 per 128-bit reg).
    readXmmF64(reg: number): number {
        const x = this.host.cpu.reg_xmm32s;
        XMM_DV.setInt32(0, x[reg * 4], true);
        XMM_DV.setInt32(4, x[reg * 4 + 1], true);
        return XMM_DV.getFloat64(0, true);
    }
    writeXmmF64(reg: number, v: number): void {
        XMM_DV.setFloat64(0, v, true);
        const x = this.host.cpu.reg_xmm32s;
        x[reg * 4] = XMM_DV.getInt32(0, true);
        x[reg * 4 + 1] = XMM_DV.getInt32(4, true);
    }

    push32(val: number): void {
        const esp = (this.host.cpu.reg32[4] - 4) >>> 0;
        this.host.cpu.reg32[4] = esp | 0;
        this.host.currentAS.writeU32(esp, val >>> 0);
    }
    pop32(): number {
        const esp = this.host.cpu.reg32[4] >>> 0;
        const v = this.host.currentAS.readU32(esp);
        this.host.cpu.reg32[4] = (esp + 4) | 0;
        return v;
    }
    push16(val: number): void {
        const esp = (this.host.cpu.reg32[4] - 2) >>> 0;
        this.host.cpu.reg32[4] = esp | 0;
        this.host.currentAS.writeBytes(esp, new Uint8Array([val & 0xFF, (val >>> 8) & 0xFF]));
    }
    pop16(): number {
        const esp = this.host.cpu.reg32[4] >>> 0;
        const b = this.host.currentAS.readBytes(esp, 2);
        this.host.cpu.reg32[4] = (esp + 2) | 0;
        return b[0] | (b[1] << 8);
    }
    segBase(_sel: number): number { return 0; } // flat in PE mode; FS handled via fsBase
}
