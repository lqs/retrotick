import { GuestCpu, SEG_CS, SEG_LDTR, SEG_SS, SEG_TR, type SegmentState } from './guest-cpu';
import { GuestMemory } from './guest-memory';
import { TRAP_CODE, TRAP_OUT_SIZE, TRAP_PORT } from './trap';
import { V86Host } from './v86-host';

// 16-bit protected mode for Win16: programs run at ring 3 on LDT selectors.
//
// A selector's base is `selector << 16` unless an API moves it, so a far pointer
// packed as a DWORD equals the linear address. Linear space is paged in 64KB tiles
// that are backed by v86 RAM on first use.

const MEMORY_SIZE = 256 * 1024 * 1024;
const TILE_SHIFT = 16;
const TILE_SIZE = 1 << TILE_SHIFT;
const TILE_COUNT = 0x10000;
const PAGE_SHIFT = 12;
const PAGE_SIZE = 1 << PAGE_SHIFT;
const PAGES_PER_TILE = TILE_SIZE / PAGE_SIZE;

// Physical (= linear, supervisor-only) addresses of the system structures
const GDT_PHYS = 0x1000;
const IDT_PHYS = 0x2000;
const TSS_PHYS = 0x3000;
const PAGE_DIR_PHYS = 0x4000;
const INT_STUBS_PHYS = 0x5000;
const RING0_STACK_TOP = 0x9000;
const LDT_PHYS = 0x10000;
const SYSTEM_END = 0x20000;
/** RAM for programs starts above v86's video memory window and ROM */
const PROGRAM_RAM_PHYS = 0x100000;
/** Tiles below this one are not visible to programs */
const FIRST_USER_TILE = 0x0F;

const RING0_CODE = 0x08, RING0_DATA = 0x10, TSS_SELECTOR = 0x18, LDT_SELECTOR = 0x20;
const GDT_ENTRIES = 5;
const IDT_ENTRIES = 256;
const INT_STUB_SIZE = 4;

const ACCESS_RING0_CODE = 0x9A, ACCESS_RING0_DATA = 0x92, ACCESS_TSS = 0x8B, ACCESS_LDT = 0x82;
const ACCESS_USER_CODE = 0xFA, ACCESS_USER_DATA = 0xF2;
const GATE_USER = 0xEE, GATE_KERNEL = 0x8E;
const FLAG_4K = 0x8, FLAG_32BIT = 0x4;

const PTE_SUPERVISOR = 0x3, PTE_USER = 0x7;
const CR0_PROTECTED_PAGED = 0x80000033 | 0; // PG | NE | ET | MP | PE
const EFLAGS_USER = 0x3202;                 // IOPL 3, IF

const EXC_PAGE_FAULT = 14;
const EXCEPTIONS_WITH_ERROR_CODE = new Set([8, 10, 11, 12, 13, 14, 17]);
const EXCEPTION_COUNT = 32;
const OP_INT = 0xCD;
const SELECTOR_TI_RPL = 7;

/** Windows sizes segments in 32-byte units */
const SEGMENT_GRANULARITY_MASK = 0x1F;

export class NeMemory extends GuestMemory {
  /** Physical base per 64KB tile as seen from JS, 0 = not backed yet */
  private tiles = new Uint32Array(TILE_COUNT);
  private nextFrame = PROGRAM_RAM_PHYS;

  constructor(host: V86Host) {
    super(host);
    for (let page = 0; page < SYSTEM_END; page += PAGE_SIZE) this.mapPage(page, page, PTE_SUPERVISOR);
  }

  private allocPhysical(size: number): number {
    const phys = this.nextFrame;
    if (phys + size > this.host.state.ram.length) throw new Error('Out of guest memory');
    this.nextFrame += size;
    return phys;
  }

  private mapPage(linear: number, phys: number, flags: number): void {
    const view = this.host.state.ramView;
    const dirEntry = PAGE_DIR_PHYS + (linear >>> 22) * 4;
    let table = view.getUint32(dirEntry, true) & ~(PAGE_SIZE - 1);
    if (!table) {
      // Page tables come from tile-sized chunks to keep tiles 64KB-aligned
      if (this.tableFree === this.tableEnd) {
        this.tableFree = this.allocPhysical(TILE_SIZE);
        this.tableEnd = this.tableFree + TILE_SIZE;
      }
      table = this.tableFree;
      this.tableFree += PAGE_SIZE;
      view.setUint32(dirEntry, table | PTE_USER, true);
    }
    view.setUint32(table + ((linear >>> PAGE_SHIFT) & 0x3FF) * 4, phys | flags, true);
  }
  private tableFree = 0;
  private tableEnd = 0;

  /** Back a tile with RAM and, for program-visible tiles, map it for the guest */
  mapTile(tile: number): number {
    let phys = this.tiles[tile];
    if (phys) return phys;
    phys = this.allocPhysical(TILE_SIZE);
    this.attach(tile, phys);
    return phys;
  }

  private attach(tile: number, phys: number): void {
    this.tiles[tile] = phys;
    if (tile < FIRST_USER_TILE) return;
    for (let i = 0; i < PAGES_PER_TILE; i++) {
      this.mapPage(((tile << TILE_SHIFT) >>> 0) + i * PAGE_SIZE, phys + i * PAGE_SIZE, PTE_USER);
    }
    this.host.raw.full_clear_tlb();
  }

  /** Make `tile` show the same memory as `source` */
  aliasTile(tile: number, source: number): void {
    const phys = this.mapTile(source);
    if (this.tiles[tile] !== phys) this.attach(tile, phys);
  }

  protected physical(addr: number, write: boolean): number {
    const tile = addr >>> TILE_SHIFT;
    const base = this.tiles[tile] || (write ? this.mapTile(tile) : 0);
    return base ? base + (addr & (TILE_SIZE - 1)) : -1;
  }
}

/** A Map that reports every change, so descriptors follow plain `set` calls */
class WatchedMap extends Map<number, number> {
  onChange: ((key: number) => void) | null = null;
  set(key: number, value: number): this {
    super.set(key, value);
    this.onChange?.(key);
    return this;
  }
  delete(key: number): boolean {
    const had = super.delete(key);
    if (had) this.onChange?.(key);
    return had;
  }
}

interface Trap { vector: number; errorCode: number }

export class NeCpu extends GuestCpu {
  readonly segBases: Map<number, number>;
  readonly segLimits: Map<number, number>;
  readonly realMode = false;
  /** Selectors whose descriptor is executable; all others are writable data */
  private codeSelectors = new Set<number>();
  private trapEip = -1;

  /** INT n executed by the program; returns false when nothing serves it */
  onInterrupt: (vector: number) => boolean = () => false;

  constructor(host: V86Host, private readonly tiles: NeMemory) {
    super(host, tiles);
    const update = (sel: number) => this.writeSelector(sel);
    const bases = new WatchedMap(), limits = new WatchedMap();
    bases.onChange = limits.onChange = update;
    this.segBases = bases;
    this.segLimits = limits;
    this.enterProtectedMode();
    host.raw.io.register_write(TRAP_PORT, this, () => {
      this.trapEip = (this.eip - TRAP_OUT_SIZE) >>> 0;
      host.stop();
    });
  }

  private enterProtectedMode(): void {
    const { ram, ramView: view } = this.host.state;
    const descriptor = (sel: number, base: number, limit: number, access: number, flags: number) =>
      writeDescriptor(view, GDT_PHYS + (sel & ~7), base, limit, access, flags);
    const flat = { base: 0, limit: 0xFFFFF, flags: FLAG_4K | FLAG_32BIT };
    descriptor(RING0_CODE, flat.base, flat.limit, ACCESS_RING0_CODE, flat.flags);
    descriptor(RING0_DATA, flat.base, flat.limit, ACCESS_RING0_DATA, flat.flags);
    descriptor(TSS_SELECTOR, TSS_PHYS, 0x67, ACCESS_TSS, 0);
    descriptor(LDT_SELECTOR, LDT_PHYS, 0xFFFF, ACCESS_LDT, 0);

    view.setUint32(TSS_PHYS + 4, RING0_STACK_TOP, true); // ESP0
    view.setUint32(TSS_PHYS + 8, RING0_DATA, true);      // SS0

    for (let vector = 0; vector < IDT_ENTRIES; vector++) {
      const stub = INT_STUBS_PHYS + vector * INT_STUB_SIZE;
      ram.set(TRAP_CODE, stub);
      const gate = IDT_PHYS + vector * 8;
      view.setUint16(gate, stub & 0xFFFF, true);
      view.setUint16(gate + 2, RING0_CODE, true);
      ram[gate + 5] = EXCEPTIONS_WITH_ERROR_CODE.has(vector) ? GATE_KERNEL : GATE_USER;
      view.setUint16(gate + 6, stub >>> 16, true);
    }

    const s = this.host.state;
    s.cr[0] = CR0_PROTECTED_PAGED;
    s.cr[3] = PAGE_DIR_PHYS;
    s.protected_mode[0] = 1;
    s.gdtr_offset[0] = GDT_PHYS; s.gdtr_size[0] = GDT_ENTRIES * 8 - 1;
    s.idtr_offset[0] = IDT_PHYS; s.idtr_size[0] = IDT_ENTRIES * 8 - 1;
    s.tss_size_32[0] = 1;
    s.cpl[0] = 3;
    s.fpu_control_word[0] = 0x37F;
    this.setSegmentState(SEG_TR, TSS_SELECTOR, { base: TSS_PHYS, limit: 0x67, access: ACCESS_TSS, big: false });
    this.setSegmentState(SEG_LDTR, LDT_SELECTOR, { base: LDT_PHYS, limit: 0xFFFF, access: ACCESS_LDT, big: false });
    this.setFlags(EFLAGS_USER);
    this.host.raw.full_clear_tlb();
  }

  // --- Descriptors ---

  private limitOf(sel: number): number {
    return (this.segLimits.get(sel) ?? TILE_SIZE - 1) | SEGMENT_GRANULARITY_MASK;
  }

  private writeSelector(sel: number): void {
    if ((sel & SELECTOR_TI_RPL) !== SELECTOR_TI_RPL) return;
    const entry = LDT_PHYS + (sel & ~SELECTOR_TI_RPL);
    const base = this.segBases.get(sel);
    const { ram, ramView } = this.host.state;
    if (base === undefined) { ram.fill(0, entry, entry + 8); return; }
    let limit = this.limitOf(sel);
    let flags = 0;
    if (limit > 0xFFFFF) { limit >>>= PAGE_SHIFT; flags = FLAG_4K; }
    writeDescriptor(ramView, entry, base, limit, this.isCode(sel) ? ACCESS_USER_CODE : ACCESS_USER_DATA, flags);
  }

  isCode(sel: number): boolean { return this.codeSelectors.has(sel); }

  setCode(sel: number, executable: boolean): void {
    if (executable) this.codeSelectors.add(sel); else this.codeSelectors.delete(sel);
    this.writeSelector(sel);
  }

  /** The selector whose segment contains `linear`, preferring executable ones */
  findCodeSelector(linear: number): number | undefined {
    const natural = linear >>> TILE_SHIFT;
    if (this.isCode(natural)) return natural;
    for (const sel of this.codeSelectors) {
      const base = this.segBases.get(sel);
      if (base !== undefined && linear >= base && linear < base + TILE_SIZE) return sel;
    }
    return undefined;
  }

  segBase(sel: number): number { return this.segBases.get(sel | SELECTOR_TI_RPL) ?? 0; }

  protected resolveSegment(sel: number, index: number): SegmentState {
    const base = this.segBases.get(sel | SELECTOR_TI_RPL);
    if (base === undefined) return { base: 0, limit: 0, access: 0, big: false, isNull: true };
    const access = index === SEG_CS ? ACCESS_USER_CODE
      : index === SEG_SS || !this.isCode(sel) ? ACCESS_USER_DATA : ACCESS_USER_CODE;
    return { base, limit: this.limitOf(sel), access, big: false };
  }

  // --- Execution ---

  step(): void {
    this.trapEip = -1;
    this.host.run();
    if (this.trapEip < 0) return;
    if (this.trapEip >= SYSTEM_END) {
      // An API thunk: leave EIP on it so the caller can dispatch the call
      this.eip = this.trapEip;
      return;
    }
    const vector = (this.trapEip - INT_STUBS_PHYS) / INT_STUB_SIZE;
    this.handleTrap(this.unwindTrap(vector));
  }

  /** Drop the ring 0 frame pushed for `vector` and return to the interrupted context */
  private unwindTrap(vector: number): Trap {
    const view = this.host.state.ramView;
    let frame = this.reg[4] >>> 0;
    let errorCode = 0;
    if (EXCEPTIONS_WITH_ERROR_CODE.has(vector)) { errorCode = view.getUint32(frame, true); frame += 4; }
    const [ip, cs, flags, sp, ss] = [0, 4, 8, 12, 16].map(offset => view.getUint32(frame + offset, true));
    this.host.state.cpl[0] = 3;
    this.loadSegment(SEG_CS, cs);
    this.loadSegment(SEG_SS, ss);
    this.reg[4] = sp;
    this.setFlags(flags);
    this.eip = (this.segBase(cs) + ip) >>> 0;
    return { vector, errorCode };
  }

  private handleTrap({ vector, errorCode }: Trap): void {
    if (vector === EXC_PAGE_FAULT) {
      const tile = this.host.state.cr[2] >>> TILE_SHIFT;
      if (tile >= FIRST_USER_TILE) { this.tiles.mapTile(tile); return; }
    }
    const isIntInstruction = this.mem.readU8(this.eip - 2) === OP_INT && this.mem.readU8(this.eip - 1) === vector;
    if (isIntInstruction || vector >= EXCEPTION_COUNT) {
      if (!this.onInterrupt(vector)) console.warn(`[NE] Unhandled INT ${vector.toString(16)}h`);
      return;
    }
    this.halted = true;
    const code = [...this.mem.slice(this.eip >>> 0, 8)].map(b => b.toString(16).padStart(2, '0')).join(' ');
    this.haltReason = `CPU exception ${vector} (error code 0x${errorCode.toString(16)}) `
      + `at ${this.cs.toString(16)}:${((this.eip - this.segBase(this.cs)) & 0xFFFF).toString(16)} [${code}]`;
  }

  /** Fill `[start, end)` with trap code so that calls to any thunk address reach JS */
  installThunks(start: number, end: number): void {
    const code = new Uint8Array(end - start);
    for (let i = 0; i < code.length; i++) code[i] = TRAP_CODE[i % TRAP_CODE.length];
    this.mem.copyFrom(start, code);
  }
}

function writeDescriptor(view: DataView, at: number, base: number, limit: number, access: number, flags: number): void {
  view.setUint32(at, ((limit & 0xFFFF) | (base << 16)) >>> 0, true);
  view.setUint32(at + 4, (((base >>> 16) & 0xFF) | (access << 8) | (limit & 0xF0000) | (flags << 20) | (base & 0xFF000000)) >>> 0, true);
}

export async function createNeMachine(): Promise<{ cpu: NeCpu; memory: NeMemory }> {
  const host = await V86Host.create(MEMORY_SIZE);
  const memory = new NeMemory(host);
  return { cpu: new NeCpu(host, memory), memory };
}
