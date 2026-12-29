import type { Emulator } from '../emulator';

/** Segment (or selector) and offset through which the running program can reach `linear` */
export function toFarPointer(emu: Emulator, linear: number): { segment: number; offset: number } {
  // Win16 selectors map 64KB tiles, real-mode segments 16-byte paragraphs
  return emu.isNE
    ? { segment: (linear >>> 16) & 0xFFFF, offset: linear & 0xFFFF }
    : { segment: (linear >>> 4) & 0xFFFF, offset: linear & 0xF };
}
