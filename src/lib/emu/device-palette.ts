import type { Emulator } from './emulator';

// Win16 programs are told of a screen with 256 colors. Pixels of its bitmaps are numbers in this palette.

/** The colors of the system: the first and the last ten */
const FIRST = [0x000000, 0x800000, 0x008000, 0x808000, 0x000080, 0x800080, 0x008080, 0xC0C0C0, 0xC0DCC0, 0xA6CAF0];
const LAST = [0xFFFBF0, 0xA0A0A4, 0x808080, 0xFF0000, 0x00FF00, 0xFFFF00, 0x0000FF, 0xFF00FF, 0x00FFFF, 0xFFFFFF];
/** The colors of the default palette */
export const STATIC_COLORS: readonly number[] = [...FIRST, ...LAST];
const COLORS = 256, LEVELS = 6, LEVEL_STEP = 51;

const cube = Array.from({ length: LEVELS ** 3 }, (_, i) =>
  ((Math.floor(i / LEVELS ** 2) * LEVEL_STEP) << 16) | ((Math.floor(i / LEVELS) % LEVELS * LEVEL_STEP) << 8) | (i % LEVELS * LEVEL_STEP));
const between = COLORS - FIRST.length - LAST.length - cube.length;
const grays = Array.from({ length: between }, (_, i) => Math.round((i + 1) * 255 / (between + 1)) * 0x010101);

/** 0xRRGGBB */
export const SYSTEM_PALETTE: readonly number[] = [...FIRST, ...cube, ...grays, ...LAST];

export const deviceDepth = (emu: Emulator): number => (emu.isNE ? 8 : 32);

const nearest = new Map<number, number>(SYSTEM_PALETTE.map((color, i): [number, number] => [color, i]).reverse());

/** Number of the color of the palette that is most like a color */
export function paletteIndex(red: number, green: number, blue: number): number {
  const color = (red << 16) | (green << 8) | blue;
  let found = nearest.get(color);
  if (found === undefined) {
    let least = Infinity;
    found = 0;
    SYSTEM_PALETTE.forEach((other, i) => {
      const distance = ((other >> 16) - red) ** 2 + (((other >> 8) & 0xFF) - green) ** 2 + ((other & 0xFF) - blue) ** 2;
      if (distance < least) { least = distance; found = i; }
    });
    nearest.set(color, found);
  }
  return found;
}
