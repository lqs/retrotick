import { readPublicFile } from '../public-files';
import type { V86Instance, V86IO } from '../v86/types';

/** Entry points v86 uses for IN and OUT */
interface PortDispatch {
  port_read8(port: number): number;
  port_read16(port: number): number;
  port_read32(port: number): number;
  port_write8(port: number, val: number): void;
  port_write16(port: number, val: number): void;
  port_write32(port: number, val: number): void;
}

/** Subset of v86's CPU object used by the 16-bit machines. */
interface RawV86Cpu {
  wasm_memory: WebAssembly.Memory;
  mem8: Uint8Array;
  reg32: Int32Array; sreg: Uint16Array; cr: Int32Array; dreg: Int32Array;
  flags: Int32Array; flags_changed: Int32Array;
  instruction_pointer: Int32Array; previous_ip: Int32Array;
  segment_offsets: Int32Array; segment_limits: Uint32Array;
  segment_access_bytes: Uint8Array; segment_is_null: Uint8Array;
  protected_mode: Int32Array; is_32: Int32Array; stack_size_32: Int32Array;
  cpl: Uint8Array; in_hlt: Uint8Array;
  gdtr_offset: Int32Array; gdtr_size: Int32Array;
  idtr_offset: Int32Array; idtr_size: Int32Array;
  tss_size_32: Int32Array; instruction_counter: Uint32Array;
  fpu_st: Int32Array; fpu_stack_ptr: Uint8Array; fpu_stack_empty: Uint8Array;
  fpu_control_word: Uint16Array; fpu_status_word: Uint16Array;
  reg_xmm32s: Int32Array;
  devices: { vga: { vga_memory_read(addr: number): number; vga_memory_write(addr: number, val: number): void } };
  set_pam(...registers: number[]): void;
  io: V86IO & PortDispatch;
  main_loop(): number;
  get_eflags(): number;
  update_state_flags(): void;
  full_clear_tlb(): void;
  get_pic_addr_master(): number;
  get_pic_addr_slave(): number;
  handle_irqs(): void;
  device_raise_irq(irq: number): void;
  device_lower_irq(irq: number): void;
  jit_dirty_cache(start: number, end: number): void;
  fpu_get_sti_f64(i: number): number;
  run_hardware_timers(...args: unknown[]): number;
}

const VIEW_NAMES = [
  'reg32', 'sreg', 'cr', 'flags', 'flags_changed', 'instruction_pointer', 'previous_ip',
  'segment_offsets', 'segment_limits', 'segment_access_bytes', 'segment_is_null',
  'protected_mode', 'is_32', 'stack_size_32', 'cpl', 'in_hlt',
  'gdtr_offset', 'gdtr_size', 'idtr_offset', 'idtr_size', 'tss_size_32', 'instruction_counter',
  'fpu_st', 'fpu_stack_ptr', 'fpu_stack_empty', 'fpu_control_word', 'fpu_status_word', 'reg_xmm32s',
] as const;

/** Direct typed-array windows onto the CPU state inside v86's wasm memory. */
export type StateViews = Pick<RawV86Cpu, typeof VIEW_NAMES[number]> & { ram: Uint8Array; ramView: DataView };

type TypedArrayCtor = new (buffer: ArrayBufferLike, byteOffset: number, length: number) => never;

const BIOS_SIZE = 0x10000;
const HLT = 0xF4;
/** Milliseconds until the next device event; no emulated device ever needs one. */
const NO_TIMER_MS = 100;

let wasmBytes: Promise<ArrayBuffer> | null = null;

/** The v86 module; shared by every machine on the page */
export const readV86Wasm = (): Promise<ArrayBuffer> => readPublicFile('v86.wasm');

/** One v86 instance driven synchronously from JS, with its own devices disconnected. */
export class V86Host {
  readonly raw: RawV86Cpu;
  private views: StateViews;

  private constructor(raw: RawV86Cpu) {
    this.raw = raw;
    this.views = this.mapViews();
    raw.run_hardware_timers = () => NO_TIMER_MS;
  }

  static async create(memorySize: number): Promise<V86Host> {
    wasmBytes ??= readV86Wasm();
    wasmBytes.catch(() => { wasmBytes = null; });
    const [bytes, { V86 }] = await Promise.all([wasmBytes, import('v86')]);
    const instance = new (V86 as unknown as new (options: unknown) => V86Instance)({
      bios: { buffer: new Uint8Array(BIOS_SIZE).fill(HLT).buffer },
      memory_size: memorySize,
      vga_memory_size: 1024 * 1024,
      autostart: false, log_level: 0,
      disable_keyboard: true, disable_mouse: true, disable_speaker: true,
      wasm_fn: async (env: WebAssembly.Imports) =>
        (await WebAssembly.instantiate(bytes as BufferSource, env) as WebAssembly.WebAssemblyInstantiatedSource).instance.exports,
    });
    await new Promise<void>(resolve => instance.add_listener('emulator-loaded', () => resolve()));
    return new V86Host(instance.v86.cpu as unknown as RawV86Cpu);
  }

  /** State views; wasm memory growth detaches the old ones, so never keep them. */
  get state(): StateViews {
    if (this.views.reg32.byteLength === 0) this.views = this.mapViews();
    return this.views;
  }

  private mapViews(): StateViews {
    const buffer = this.raw.wasm_memory.buffer;
    const map = (name: typeof VIEW_NAMES[number]) => {
      const proxy = this.raw[name] as unknown as { byteOffset: number; length: number; constructor: TypedArrayCtor };
      const ctor = VIEW_CTORS[name];
      return new ctor(buffer, proxy.byteOffset, proxy.length);
    };
    const views = Object.fromEntries(VIEW_NAMES.map(name => [name, map(name)]));
    const { byteOffset, length } = this.raw.mem8;
    views.ram = new Uint8Array(buffer, byteOffset, length) as never;
    views.ramView = new DataView(buffer, byteOffset, length) as never;
    return views as unknown as StateViews;
  }

  private stopping = false;

  /**
   * Run guest code until `stop()` is called from a port callback, the guest halts,
   * or the time slice (about 1 ms) ends.
   */
  run(): void {
    this.stopping = false;
    this.raw.main_loop();
    if (this.stopping) this.state.in_hlt[0] = 0;
  }

  /** End the current `run()` after the instruction that triggered the callback. */
  stop(): void {
    this.stopping = true;
    this.state.in_hlt[0] = 1;
  }

  /** The guest executed HLT and waits for an interrupt */
  get idle(): boolean { return this.state.in_hlt[0] !== 0; }
  set idle(on: boolean) { this.state.in_hlt[0] = on ? 1 : 0; }
}

const VIEW_CTORS = {
  reg32: Int32Array, sreg: Uint16Array, cr: Int32Array, flags: Int32Array, flags_changed: Int32Array,
  instruction_pointer: Int32Array, previous_ip: Int32Array,
  segment_offsets: Int32Array, segment_limits: Uint32Array, segment_access_bytes: Uint8Array,
  segment_is_null: Uint8Array, protected_mode: Int32Array, is_32: Int32Array, stack_size_32: Int32Array,
  cpl: Uint8Array, in_hlt: Uint8Array, gdtr_offset: Int32Array, gdtr_size: Int32Array,
  idtr_offset: Int32Array, idtr_size: Int32Array, tss_size_32: Int32Array, instruction_counter: Uint32Array,
  fpu_st: Int32Array, fpu_stack_ptr: Uint8Array, fpu_stack_empty: Uint8Array,
  fpu_control_word: Uint16Array, fpu_status_word: Uint16Array, reg_xmm32s: Int32Array,
} as unknown as Record<typeof VIEW_NAMES[number], TypedArrayCtor>;
