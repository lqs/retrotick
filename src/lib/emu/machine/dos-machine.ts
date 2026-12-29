import { FLAG_IF, GuestCpu, SEG_CS, type SegmentState } from './guest-cpu';
import { GuestMemory } from './guest-memory';
import { InterruptControllers } from './pic';
import { TRAP_CODE, TRAP_OUT_SIZE, TRAP_PORT } from './trap';
import { V86Host } from './v86-host';

// A bare PC for DOS programs: real mode at power-on, with protected mode, paging and
// interrupt delivery left entirely to v86. Interrupts go through v86's own 8259 pair;
// every other port belongs to `DosDevices`.

const MEMORY_SIZE = 64 * 1024 * 1024;

const VIDEO_START = 0xA0000;
const VIDEO_SIZE = 0x20000;
const GRAPHICS_WINDOW_SIZE = 0x10000;

/** Shadow RAM registers of the host bridge: one half-byte per block of C0000-FFFFF */
const PAM_COUNT = 7;
const PAM_WRITABLE = 0x33;

const CR0_PE = 0x1;
const EFLAGS_VM = 0x20000;
const REAL_MODE_SEGMENT: Omit<SegmentState, 'base'> = { limit: 0xFFFF, access: 0x93, big: false };

/** I/O ports and periodic work of the emulated devices */
export interface DosDevices {
  portIn(port: number): number;
  portOut(port: number, value: number): void;
  portInWord(port: number): number;
  portOutWord(port: number, value: number): void;
  /** Called about once per millisecond of guest execution */
  poll(): void;
}

/** VGA planes seen through the A0000 window */
interface PlanarWindow {
  planarRead(offset: number): number;
  planarWrite(offset: number, val: number): void;
}

export class DosMemory extends GuestMemory {
  /** Backing store of A0000-BFFFF when no planar mode is active */
  private readonly video = new Uint8Array(VIDEO_SIZE);
  private planar: PlanarWindow | null = null;

  constructor(host: V86Host) {
    super(host);
    const { raw } = host;
    raw.devices.vga.vga_memory_read = addr => this.readDevice(addr);
    raw.devices.vga.vga_memory_write = (addr, val) => this.writeDevice(addr, val & 0xFF);
    // Upper memory is plain RAM: it holds the BIOS stubs and the EMS page frame
    raw.set_pam(...new Array(PAM_COUNT).fill(PAM_WRITABLE));
  }

  setVgaPlanar(planar: PlanarWindow | null): void { this.planar = planar; }

  get length(): number { return this.host.state.ram.length; }

  protected physical(addr: number): number {
    if (addr >= VIDEO_START && addr < VIDEO_START + VIDEO_SIZE) return -1;
    return addr < this.length ? addr : -1;
  }

  protected readDevice(addr: number): number {
    const offset = (addr >>> 0) - VIDEO_START;
    if (offset < 0 || offset >= VIDEO_SIZE) return 0xFF;
    return this.planar && offset < GRAPHICS_WINDOW_SIZE ? this.planar.planarRead(offset) : this.video[offset];
  }

  protected writeDevice(addr: number, val: number): void {
    const offset = (addr >>> 0) - VIDEO_START;
    if (offset < 0 || offset >= VIDEO_SIZE) return;
    if (this.planar && offset < GRAPHICS_WINDOW_SIZE) this.planar.planarWrite(offset, val);
    else this.video[offset] = val;
  }
}

export class DosCpu extends GuestCpu {
  /** Service routines by the linear address of their trap */
  private readonly traps = new Map<number, () => void>();
  readonly segBases = new Map<number, number>();
  readonly pic: InterruptControllers;
  private pendingTrap = -1;
  private interruptsWereOn = false;

  constructor(host: V86Host, mem: DosMemory, private readonly devices: DosDevices) {
    super(host, mem);
    this.connectPorts();
    this.pic = new InterruptControllers(host.raw);
    host.raw.run_hardware_timers = () => {
      devices.poll();
      return 1;
    };
  }

  // --- Devices ---

  private connectPorts(): void {
    const { host, devices } = this;
    const { io } = host.raw;
    io.register_write(TRAP_PORT, this, () => this.enterTrap());
    const writeTrapPort = io.port_write8.bind(io);
    io.port_read8 = port => devices.portIn(port) & 0xFF;
    io.port_read16 = port => devices.portInWord(port) & 0xFFFF;
    io.port_read32 = port => io.port_read16(port) | (io.port_read16(port + 2) << 16);
    io.port_write8 = (port, val) => {
      if (port === TRAP_PORT) writeTrapPort(port, val); else devices.portOut(port, val & 0xFF);
    };
    io.port_write16 = (port, val) => devices.portOutWord(port, val & 0xFFFF);
    io.port_write32 = (port, val) => {
      io.port_write16(port, val & 0xFFFF);
      io.port_write16(port + 2, val >>> 16);
    };
  }

  // --- Segments ---

  get realMode(): boolean {
    return !(this.host.state.cr[0] & CR0_PE) || (this.host.state.flags[0] & EFLAGS_VM) !== 0;
  }

  segBase(sel: number): number {
    if (this.realMode) return (sel & 0xFFFF) << 4;
    const { sreg, segment_offsets } = this.host.state;
    const index = sreg.indexOf(sel);
    return index >= 0 ? segment_offsets[index] >>> 0 : 0;
  }

  protected resolveSegment(sel: number, index: number): SegmentState {
    const base = (sel & 0xFFFF) << 4;
    if (index === SEG_CS) return { base, ...REAL_MODE_SEGMENT };
    // Loading a real-mode segment keeps the cached limit, which "unreal mode" relies on
    const { segment_limits, segment_access_bytes } = this.host.state;
    return { base, limit: segment_limits[index], access: segment_access_bytes[index], big: false };
  }

  // --- Traps ---

  /** Write a trap at `linear` that runs `service`; returns the address after it */
  installTrap(linear: number, service: () => void): number {
    this.mem.copyFrom(linear, Uint8Array.from(TRAP_CODE));
    this.traps.set(linear, service);
    return linear + TRAP_CODE.length;
  }

  private enterTrap(): void {
    const linear = (this.eip - TRAP_OUT_SIZE) >>> 0;
    if (!this.traps.has(linear)) return;
    this.pendingTrap = linear;
    // Keep interrupts away until the service has run
    const { flags } = this.host.state;
    this.interruptsWereOn = (flags[0] & FLAG_IF) !== 0;
    flags[0] &= ~FLAG_IF;
    this.host.stop();
  }

  step(): void {
    this.pendingTrap = -1;
    this.host.run();
    if (this.pendingTrap < 0) return;
    if (this.interruptsWereOn) this.host.state.flags[0] |= FLAG_IF;
    this.eip = this.pendingTrap;
    this.traps.get(this.pendingTrap)!();
    // v86 looks for interrupts when an instruction such as IRET enables them, and the
    // services return without one. Programs polling them would never see an interrupt.
    if (!this.halted && this.host.state.flags[0] & FLAG_IF) this.pic.deliver();
  }

  /** Continue behind the trap that is being served */
  skipTrap(): void { this.eip = this.pendingTrap + TRAP_CODE.length; }
}

export async function createDosMachine(devices: DosDevices): Promise<{ cpu: DosCpu; memory: DosMemory }> {
  const host = await V86Host.create(MEMORY_SIZE);
  const memory = new DosMemory(host);
  return { cpu: new DosCpu(host, memory, devices), memory };
}
