import { Memory } from '../memory';
import type { V86Host } from './v86-host';

const PAGE_SIZE = 0x1000;
const PAGE_MASK = PAGE_SIZE - 1;

/**
 * JS view of guest linear memory that lives in v86's RAM.
 * Subclasses decide how linear addresses map to physical ones.
 */
export abstract class GuestMemory extends Memory {
  constructor(protected readonly host: V86Host) { super(); }

  /** Physical address backing `addr`, or -1 when nothing does. `write` may allocate. */
  protected abstract physical(addr: number, write: boolean): number;
  /** Accesses to memory-mapped devices; the default is open bus. */
  protected readDevice(_addr: number): number { return 0; }
  protected writeDevice(_addr: number, _val: number): void { /* open bus */ }

  readU8(addr: number): number {
    addr >>>= 0;
    const p = this.physical(addr, false);
    return p < 0 ? this.readDevice(addr) : this.host.state.ram[p];
  }

  readU16(addr: number): number {
    addr >>>= 0;
    if ((addr & PAGE_MASK) <= PAGE_SIZE - 2) {
      const p = this.physical(addr, false);
      if (p >= 0) return this.host.state.ramView.getUint16(p, true);
    }
    return this.readU8(addr) | (this.readU8(addr + 1) << 8);
  }

  readU32(addr: number): number {
    addr >>>= 0;
    if ((addr & PAGE_MASK) <= PAGE_SIZE - 4) {
      const p = this.physical(addr, false);
      if (p >= 0) return this.host.state.ramView.getUint32(p, true);
    }
    return (this.readU16(addr) | (this.readU16(addr + 2) << 16)) >>> 0;
  }

  writeU8(addr: number, val: number): void {
    addr >>>= 0;
    const p = this.physical(addr, true);
    if (p < 0) { this.writeDevice(addr, val & 0xFF); return; }
    this.host.state.ram[p] = val;
    this.host.raw.jit_dirty_cache(p, p + 1);
  }

  writeU16(addr: number, val: number): void {
    addr >>>= 0;
    if ((addr & PAGE_MASK) <= PAGE_SIZE - 2) {
      const p = this.physical(addr, true);
      if (p >= 0) {
        this.host.state.ramView.setUint16(p, val, true);
        this.host.raw.jit_dirty_cache(p, p + 2);
        return;
      }
    }
    this.writeU8(addr, val);
    this.writeU8(addr + 1, val >> 8);
  }

  writeU32(addr: number, val: number): void {
    addr >>>= 0;
    if ((addr & PAGE_MASK) <= PAGE_SIZE - 4) {
      const p = this.physical(addr, true);
      if (p >= 0) {
        this.host.state.ramView.setUint32(p, val, true);
        this.host.raw.jit_dirty_cache(p, p + 4);
        return;
      }
    }
    this.writeU16(addr, val);
    this.writeU16(addr + 2, val >>> 16);
  }

  /** Visit [addr, addr+len) one page at a time; `phys` is -1 for device memory. */
  private eachPage(addr: number, len: number, write: boolean, visit: (phys: number, offset: number, count: number) => void): void {
    for (let done = 0; done < len;) {
      const at = (addr + done) >>> 0;
      const count = Math.min(PAGE_SIZE - (at & PAGE_MASK), len - done);
      visit(this.physical(at, write), done, count);
      done += count;
    }
  }

  fill(addr: number, len: number, val: number): void {
    this.eachPage(addr, len, true, (phys, offset, count) => {
      if (phys < 0) {
        for (let i = 0; i < count; i++) this.writeDevice(addr + offset + i, val & 0xFF);
        return;
      }
      this.host.state.ram.fill(val, phys, phys + count);
      this.host.raw.jit_dirty_cache(phys, phys + count);
    });
  }

  copyFrom(addr: number, data: Uint8Array): void {
    this.eachPage(addr, data.length, true, (phys, offset, count) => {
      if (phys < 0) {
        for (let i = 0; i < count; i++) this.writeDevice(addr + offset + i, data[offset + i]);
        return;
      }
      this.host.state.ram.set(data.subarray(offset, offset + count), phys);
      this.host.raw.jit_dirty_cache(phys, phys + count);
    });
  }

  slice(addr: number, len: number): Uint8Array {
    const result = new Uint8Array(len);
    this.eachPage(addr, len, false, (phys, offset, count) => {
      if (phys >= 0) result.set(this.host.state.ram.subarray(phys, phys + count), offset);
      else for (let i = 0; i < count; i++) result[offset + i] = this.readDevice(addr + offset + i);
    });
    return result;
  }

  copyBlock(dst: number, src: number, len: number): void {
    this.copyFrom(dst, this.slice(src, len));
  }
}
