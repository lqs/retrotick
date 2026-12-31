import type { Emulator } from '../../emulator';
import { DIB_PAL_COLORS } from '../types';
import type { PaletteInfo } from './types';
import { SYSTEM_PALETTE } from '../../device-palette';

const SIZEOF_BITMAPCOREHEADER = 12;

/** The color table of a DIB as 0xRRGGBB; its entries may be numbers of colors in the palette of a DC */
export function dibColors(emu: Emulator, hdc: number, header: number, usage: number): number[] {
  const { memory } = emu, size = memory.readU32(header), core = size === SIZEOF_BITMAPCOREHEADER;
  const depth = memory.readU16(header + (core ? 10 : 14)), count = (core ? 0 : memory.readU32(header + 32)) || (depth <= 8 ? 1 << depth : 0);
  if (depth > 8) return [];
  const table = header + size, palette = emu.handles.get<PaletteInfo>(emu.getDC(hdc)?.selectedPalette ?? 0);
  return Array.from({ length: Math.min(count, 1 << depth) }, (_, i) => {
    if (usage !== DIB_PAL_COLORS) return memory.readU16(table + i * (core ? 3 : 4)) | (memory.readU8(table + i * (core ? 3 : 4) + 2) << 16);
    const index = memory.readU16(table + i * 2);
    if (!palette) return SYSTEM_PALETTE[index] ?? 0;
    const at = (index % Math.max(1, palette.count)) * 4;
    return (palette.entries[at] << 16) | (palette.entries[at + 1] << 8) | palette.entries[at + 2];
  });
}
