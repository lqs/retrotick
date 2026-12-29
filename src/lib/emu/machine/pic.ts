interface PicHost {
  wasm_memory: WebAssembly.Memory;
  get_pic_addr_master(): number;
  get_pic_addr_slave(): number;
  device_raise_irq(irq: number): void;
  device_lower_irq(irq: number): void;
  handle_irqs(): void;
}

// The 8259 pair lives inside v86's wasm module, which answers the guest's port accesses
// on its own. The host side therefore works on the controllers' state directly.

const STATE_SIZE = 4;
/** Lines the guest left enabled (the inverse of the mask register) */
const ENABLED = 0;
const VECTOR_BASE = 1;
const IN_SERVICE = 2;
const REQUESTED = 3;

const MASTER_BASE = 0x08, SLAVE_BASE = 0x70;
const ALL_LINES = 0xFF;
const CASCADE_LINE = 2;
const LINES = 8;

export class InterruptControllers {
  /** By default as the BIOS leaves them, with nothing masked */
  constructor(private readonly raw: PicHost, masterBase = MASTER_BASE, enabled = ALL_LINES) {
    this.state(0).set([enabled, masterBase, 0, 0]);
    this.state(LINES).set([ALL_LINES, SLAVE_BASE, 0, 0]);
  }

  /** The registers of the controller that `irq` belongs to; not to be kept */
  private state(irq: number): Uint8Array {
    const { raw } = this;
    const address = irq < LINES ? raw.get_pic_addr_master() : raw.get_pic_addr_slave();
    return new Uint8Array(raw.wasm_memory.buffer, address, STATE_SIZE);
  }

  /** Signal an edge on an interrupt line */
  raise(irq: number): void {
    this.raw.device_lower_irq(irq);
    this.raw.device_raise_irq(irq);
  }

  /** Enter the handler of the most urgent request, if there is one */
  deliver(): void { this.raw.handle_irqs(); }

  /** True until the guest starts to handle `irq` */
  isRequested(irq: number): boolean {
    return (this.state(irq)[REQUESTED] & (1 << (irq % LINES))) !== 0;
  }

  /** True while the handler of `irq` has not acknowledged it */
  isInService(irq: number): boolean {
    return (this.state(irq)[IN_SERVICE] & (1 << (irq % LINES))) !== 0;
  }

  endOfInterrupt(irq: number): void {
    this.state(irq)[IN_SERVICE] &= ~(1 << (irq % LINES));
    if (irq >= LINES) this.state(0)[IN_SERVICE] &= ~(1 << CASCADE_LINE);
  }
}
