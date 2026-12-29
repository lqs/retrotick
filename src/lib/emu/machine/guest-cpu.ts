import type { X86Cpu } from '../backend';
import type { GuestMemory } from './guest-memory';
import type { V86Host } from './v86-host';
import { RegisterFile } from './register-file';
import { f64ToF80 } from '../v86/fpu80';

/** Segment register numbering shared with v86's `sreg` array */
export const SEG_ES = 0, SEG_CS = 1, SEG_SS = 2, SEG_DS = 3, SEG_FS = 4, SEG_GS = 5;
export const SEG_TR = 6, SEG_LDTR = 7;

export const FLAG_CF = 0x0001;
export const FLAG_TF = 0x0100;
export const FLAG_IF = 0x0200;
const ESP = 4;
const XMM_SIZE = 16;

/** Hidden part of a segment register */
export interface SegmentState {
  base: number;
  limit: number;
  /** Access byte of the descriptor (type, DPL, present) */
  access: number;
  big: boolean;
  isNull?: boolean;
}

/**
 * Register-level view of a v86 CPU for the 16-bit API layers.
 * `eip` is a linear address: that is how v86 itself keeps the instruction pointer.
 */
export abstract class GuestCpu extends RegisterFile implements X86Cpu {
  halted = false;
  haltReason = '';
  fsBase = 0;

  constructor(readonly host: V86Host, readonly mem: GuestMemory) { super(); }

  /** Run guest code until something needs JS or the time slice ends. */
  abstract step(): void;
  /** Base address of a selector (or real-mode segment) */
  abstract segBase(sel: number): number;
  /** Selectors in use; empty where segments are not looked up in a table */
  abstract readonly segBases: Map<number, number>;
  abstract readonly realMode: boolean;
  protected abstract resolveSegment(sel: number, index: number): SegmentState;

  get reg(): Int32Array { return this.host.state.reg32; }

  get eip(): number { return this.host.state.instruction_pointer[0]; }
  set eip(linear: number) {
    const { instruction_pointer, previous_ip } = this.host.state;
    instruction_pointer[0] = previous_ip[0] = linear;
  }

  get es(): number { return this.host.state.sreg[SEG_ES]; }
  set es(sel: number) { this.loadSegment(SEG_ES, sel); }
  get cs(): number { return this.host.state.sreg[SEG_CS]; }
  set cs(sel: number) { this.loadSegment(SEG_CS, sel); }
  get ss(): number { return this.host.state.sreg[SEG_SS]; }
  set ss(sel: number) { this.loadSegment(SEG_SS, sel); }
  get ds(): number { return this.host.state.sreg[SEG_DS]; }
  set ds(sel: number) { this.loadSegment(SEG_DS, sel); }
  get fs(): number { return this.host.state.sreg[SEG_FS]; }
  set fs(sel: number) { this.loadSegment(SEG_FS, sel); }
  get gs(): number { return this.host.state.sreg[SEG_GS]; }
  set gs(sel: number) { this.loadSegment(SEG_GS, sel); }

  loadCS(sel: number): void { this.cs = sel; }

  /** True when the current code segment defaults to 32-bit operands */
  get use32(): boolean { return this.host.state.is_32[0] !== 0; }

  loadSegment(index: number, sel: number): void {
    sel &= 0xFFFF;
    this.setSegmentState(index, sel, this.resolveSegment(sel, index));
  }

  setSegmentState(index: number, sel: number, seg: SegmentState): void {
    const s = this.host.state;
    s.sreg[index] = sel;
    s.segment_offsets[index] = seg.base;
    s.segment_limits[index] = seg.limit;
    s.segment_access_bytes[index] = seg.access;
    s.segment_is_null[index] = seg.isNull ? 1 : 0;
    if (index === SEG_CS) s.is_32[0] = seg.big ? 1 : 0;
    if (index === SEG_SS) s.stack_size_32[0] = seg.big ? 1 : 0;
    this.host.raw.update_state_flags();
  }

  // --- Flags ---
  getFlags(): number { return this.host.raw.get_eflags(); }
  setFlags(val: number): void {
    const s = this.host.state;
    s.flags[0] = val | 2;
    s.flags_changed[0] = 0;
    this.host.raw.update_state_flags();
  }

  // --- Stack ---
  private get stackMask(): number { return this.host.state.stack_size_32[0] ? 0xFFFFFFFF : 0xFFFF; }
  /** Linear address of the byte SS:(E)SP points at */
  get stackTop(): number {
    const s = this.host.state;
    return (s.segment_offsets[SEG_SS] + ((s.reg32[ESP] & this.stackMask) >>> 0)) >>> 0;
  }
  private moveSP(delta: number): void {
    const mask = this.stackMask;
    const sp = this.reg[ESP];
    this.reg[ESP] = (sp & ~mask) | ((sp + delta) & mask);
  }
  push16(val: number): void { this.moveSP(-2); this.mem.writeU16(this.stackTop, val); }
  push32(val: number): void { this.moveSP(-4); this.mem.writeU32(this.stackTop, val); }
  pop16(): number { const v = this.mem.readU16(this.stackTop); this.moveSP(2); return v; }
  pop32(): number { const v = this.mem.readU32(this.stackTop); this.moveSP(4); return v; }

  // --- FPU ---
  fpuReadST0(): number { return this.host.raw.fpu_get_sti_f64(0); }
  fpuDoPop(): void {
    const s = this.host.state;
    const top = s.fpu_stack_ptr[0] & 7;
    s.fpu_stack_empty[0] |= 1 << top;
    s.fpu_stack_ptr[0] = (top + 1) & 7;
  }
  fpuPushVal(val: number): void {
    const s = this.host.state;
    const top = (s.fpu_stack_ptr[0] - 1) & 7;
    const { mantissa, signExp } = f64ToF80(val);
    s.fpu_st[top * 4] = Number(BigInt.asIntN(32, mantissa));
    s.fpu_st[top * 4 + 1] = Number(BigInt.asIntN(32, mantissa >> 32n));
    s.fpu_st[top * 4 + 2] = signExp;
    s.fpu_stack_empty[0] &= ~(1 << top);
    s.fpu_stack_ptr[0] = top;
  }

  // --- SSE ---
  readXmmF64(reg: number): number {
    const { reg_xmm32s } = this.host.state;
    return new Float64Array(reg_xmm32s.buffer, reg_xmm32s.byteOffset + reg * XMM_SIZE, 1)[0];
  }
  writeXmmF64(reg: number, val: number): void {
    const { reg_xmm32s } = this.host.state;
    new Float64Array(reg_xmm32s.buffer, reg_xmm32s.byteOffset + reg * XMM_SIZE, 1)[0] = val;
  }
}
