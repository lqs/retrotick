import type { Emulator, Win16Module } from '../emulator';
import { STOCK_BASE } from '../win32/gdi32/_helpers';

// Functions that 16- and 32-bit programs have in common are written once, for 32 bits. Here their
// arguments are widened, and the results and structures narrowed again.

/** Stock objects have these handles in 16 bits */
export const STOCK_BASE_16 = 0x8000;
const STOCK_OBJECTS = 0x100;
const SIZEOF_POINT_16 = 4, SIZEOF_POINT_32 = 8, SIZEOF_RECT_32 = 16;
/** Longest structure besides lists of points */
const SCRATCH_SIZE = 64;

export const wideHandle = (handle: number): number =>
  (handle >= STOCK_BASE_16 && handle < STOCK_BASE_16 + STOCK_OBJECTS ? handle - STOCK_BASE_16 + STOCK_BASE : handle);
export const narrowHandle = (handle: number): number => (handle >= STOCK_BASE ? handle - STOCK_BASE + STOCK_BASE_16 : handle);

/**
 * How an argument is passed on. `h`: handle; `w`: word; `s`: signed word; `d`: double word; `p`: far pointer;
 * `R`: RECT to read; `r`: RECT to fill; `P`: POINTs to read, their number is the next argument;
 * `Q`: such POINTs that are changed; `o`: POINT or SIZE to fill
 */
const SIZES: Record<string, number> = { h: 2, w: 2, s: 2, d: 4, p: 4, R: 4, r: 4, P: 4, Q: 4, o: 4 };

/** Ordinal, name, arguments, and the name in 32 bits where it differs */
export type Shared = readonly [ordinal: number, name: string, args: string, wideName?: string];

/** Memory for structures in their 32-bit form; it grows with the longest list of points */
export class Scratch {
  private at = 0;
  private size = 0;
  constructor(private readonly emu: Emulator) {}
  get(size = SCRATCH_SIZE): number {
    if (size > this.size) {
      this.size = Math.max(size, SCRATCH_SIZE, this.size * 2);
      this.at = this.emu.allocHeap(this.size);
    }
    return this.at;
  }
}

/**
 * `pair`: the 32-bit function fills a POINT or SIZE, given as one argument more, and ours returns
 * x and y in one double word
 */
export function registerShared(emu: Emulator, module: Win16Module, library: string, scratch: Scratch, entries: Shared[], returns: 'value' | 'handle' | 'pair' = 'value'): void {
  const { memory } = emu;
  const widen = (from: number, to: number, numbers: number): void => {
    for (let i = 0; i < numbers; i++) memory.writeU32(to + i * 4, memory.readI16(from + i * 2) >>> 0);
  };
  const narrow = (from: number, to: number, numbers: number): void => {
    for (let i = 0; i < numbers; i++) memory.writeU16(to + i * 2, memory.readI32(from + i * 4) & 0xFFFF);
  };

  const call = (api: string, kinds: string, sizes: number[]): number => {
    const raw = emu.readPascalArgs16(sizes);
    let write: (() => void) | null = null;
    const args = raw.map((value, i) => {
      switch (kinds[i]) {
        case 'h': return wideHandle(value);
        case 's': return value << 16 >> 16;
        case 'R': case 'r': case 'o': {
          if (!value) return 0;
          const at = scratch.get(), numbers = kinds[i] === 'o' ? 2 : 4;
          if (kinds[i] === 'R') widen(value, at, numbers);
          else {
            memory.fill(at, SIZEOF_RECT_32, 0);
            write = () => narrow(at, value, numbers);
          }
          return at;
        }
        case 'P': case 'Q': {
          const count = raw[i + 1], at = scratch.get(count * SIZEOF_POINT_32);
          widen(value, at, count * 2);
          if (kinds[i] === 'Q') write = () => narrow(at, value, count * SIZEOF_POINT_16 / 2);
          return at;
        }
        default: return value;
      }
    });
    if (returns !== 'pair') {
      const result = emu.callApi(api, ...args);
      (write as (() => void) | null)?.();
      return returns === 'handle' ? narrowHandle(result) : result;
    }
    const at = scratch.get();
    memory.fill(at, SIZEOF_POINT_32, 0);
    emu.callApi(api, ...args, at);
    return ((memory.readI32(at + 4) << 16) | (memory.readI32(at) & 0xFFFF)) >>> 0;
  };

  for (const [ordinal, name, kinds, other] of entries) {
    const sizes = [...kinds].map(kind => SIZES[kind]), api = `${library}:${other ?? name}`;
    module.register(name, sizes.reduce((sum, size) => sum + size, 0), () => call(api, kinds, sizes), ordinal);
  }
}
