import type { Emulator } from '../../emulator';
import type { KernelRuntime } from '../../v86/kernel-runtime';
import { ERROR_ACCESS_DENIED, ERROR_INVALID_ADDRESS, ERROR_INVALID_PARAMETER, ERROR_NOT_ENOUGH_MEMORY } from '../types';

const PAGE_SIZE = 0x1000, ALLOCATION_GRANULARITY = 0x10000;
const MEM_COMMIT = 0x1000, MEM_RESERVE = 0x2000, MEM_DECOMMIT = 0x4000, MEM_RELEASE = 0x8000;
const PAGE_READWRITE = 0x04, PAGE_EXECUTE_READWRITE = 0x40;
const USER_SPACE_TOP = 0x7FFD0000;

interface Region { base: number; size: number }

const roundDown = (value: number, unit: number): number => value - value % unit;
const roundUp = (value: number, unit: number): number => roundDown(value + unit - 1, unit);

/** The address ranges a program reserved with VirtualAlloc */
class Regions {
  private readonly used: Region[] = [];
  private readonly free: Region[] = [];
  constructor(private readonly emu: Emulator) {}

  containing(address: number, size = 1): Region | undefined {
    return this.used.find(r => address >= r.base && address + size <= r.base + r.size);
  }

  reserve(address: number, size: number): Region | null {
    const region = address ? { base: address, size } : this.findSpace(size);
    if (!region || region.base + size > USER_SPACE_TOP) return null;
    if (this.used.some(r => region.base < r.base + r.size && r.base < region.base + size)) return null;
    this.used.push(region);
    return region;
  }

  release(region: Region): void {
    this.used.splice(this.used.indexOf(region), 1);
    // Ranges at an address of the program's choice don't come from here
    if (region.base >= this.emu.virtualBase && region.base < this.emu.virtualPtr) this.free.push(region);
  }

  private findSpace(size: number): Region | null {
    const units = roundUp(size, ALLOCATION_GRANULARITY);
    const index = this.free.findIndex(r => roundUp(r.size, ALLOCATION_GRANULARITY) === units);
    if (index >= 0) return { base: this.free.splice(index, 1)[0].base, size };
    const base = roundUp(this.emu.virtualPtr, ALLOCATION_GRANULARITY);
    if (base + units > USER_SPACE_TOP) return null;
    this.emu.virtualPtr = base + units;
    return { base, size };
  }
}

export function registerVirtualMemory(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');
  const regions = new Regions(emu);
  // ARM programs have no page protection
  const kernel = (): KernelRuntime | null => (emu.isARM ? null : emu._v86Runtime as KernelRuntime | null);
  const fail = (error: number): number => { emu.lastError = error; return 0; };

  kernel32.register('VirtualAlloc', 4, () => { // (address, size, type, protect)
    const address = emu.readArg(0), size = emu.readArg(1), type = emu.readArg(2);
    const protect = emu.readArg(3) || PAGE_READWRITE;
    const k = kernel();
    if (!k) return emu.allocVirtual(address, size);
    if (!size) return fail(ERROR_INVALID_PARAMETER);

    const first = roundDown(address, PAGE_SIZE);
    const bytes = roundUp(address + size, PAGE_SIZE) - first;
    if (address && !(type & MEM_RESERVE)) {
      if (!regions.containing(first, bytes)) return fail(ERROR_INVALID_ADDRESS);
      k.kCommit(first, bytes, protect);
      return first;
    }
    const base = roundDown(address, ALLOCATION_GRANULARITY);
    const region = regions.reserve(base, address ? first + bytes - base : bytes);
    if (!region) return fail(address ? ERROR_INVALID_ADDRESS : ERROR_NOT_ENOUGH_MEMORY);
    if (type & MEM_COMMIT) k.kCommit(region.base, region.size, protect);
    else k.kReserve(region.base, region.size);
    return region.base;
  });

  kernel32.register('VirtualFree', 3, () => { // (address, size, type)
    const address = emu.readArg(0), size = emu.readArg(1), type = emu.readArg(2);
    const k = kernel();
    if (!k) return 1;
    // Memory from elsewhere, like the view of a file, isn't affected
    const region = regions.containing(address, size || 1);
    if (!region) return fail(ERROR_INVALID_PARAMETER);
    if (!size && address !== region.base) return fail(ERROR_INVALID_PARAMETER);
    if (type === MEM_RELEASE) {
      if (size) return fail(ERROR_INVALID_PARAMETER);
      k.kFree(region.base, region.size, MEM_RELEASE);
      regions.release(region);
    } else if (type === MEM_DECOMMIT) {
      const first = roundDown(address, PAGE_SIZE);
      const bytes = size ? roundUp(address + size, PAGE_SIZE) - first : region.size;
      k.kFree(first, bytes, MEM_DECOMMIT);
      k.kReserve(first, bytes);
    } else {
      return fail(ERROR_INVALID_PARAMETER);
    }
    return 1;
  });

  const protect = (first: number): number => { // (address, size, protect, oldProtect) from argument `first`
    const [address, size, protection, oldProtection] = [0, 1, 2, 3].map(i => emu.readArg(first + i));
    const old = kernel()?.kSetProtect(address, size, protection) ?? PAGE_EXECUTE_READWRITE;
    if (oldProtection) emu.memory.writeU32(oldProtection, old);
    return 1;
  };
  kernel32.register('VirtualProtect', 4, () => protect(0));
  // VirtualProtectEx(process, ...): only for the calling process
  kernel32.register('VirtualProtectEx', 5, () => {
    const process = emu.handles.get<{ kpid?: number; subsystem?: number }>(emu.readArg(0));
    return process?.kpid !== undefined || process?.subsystem !== undefined ? fail(ERROR_ACCESS_DENIED) : protect(1);
  });

  // Nothing is ever paged out
  kernel32.register('VirtualLock', 2, () => 1);
  kernel32.register('VirtualUnlock', 2, () => 1);
}
