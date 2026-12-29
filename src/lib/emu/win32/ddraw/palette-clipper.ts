import type { Emulator } from '../../emulator';
import type { WindowInfo } from '../user32/types';
import { clientOrigin, getClientSize } from '../user32/_helpers';
import type { ComMethods } from '../com-object';
import { DDERR_INVALIDPARAMS, DDERR_NOCLIPLIST, DD_OK, E_NOINTERFACE } from './constants';
import type { Clipper, Context, Palette } from './context';
import { readRect, type PaletteColors, type Rect } from './pixels';

const PALETTE_SIZE = 256;
const OPAQUE = 0xFF000000, WHITE = 0xFFFFFFFF;
const DDPCAPS_ALLOW256 = 0x40;
const SIZEOF_RGNDATAHEADER = 32, SIZEOF_RECT = 16, RDH_RECTANGLES = 1;

export const PALETTE_ARGS = [3, 1, 1, 2, 5, 4, 5];
export const CLIPPER_ARGS = [3, 1, 1, 4, 2, 3, 2, 3, 3];

/** What is shown until a program sets a palette: 3 bits red, 3 bits green, 2 bits blue */
export const DEFAULT_PALETTE: PaletteColors = Uint32Array.from({ length: PALETTE_SIZE }, (_, i) =>
  (OPAQUE | Math.round((i >> 5) * 255 / 7) | (Math.round(((i >> 2) & 7) * 255 / 7) << 8) | ((i & 3) * 85 << 16)) >>> 0);

function loadEntries(emu: Emulator, palette: Palette, start: number, count: number, address: number): void {
  const end = Math.min(start + count, PALETTE_SIZE);
  for (let i = start; i < end; i++) palette.colors[i] = OPAQUE | emu.memory.readU32(address + (i - start) * 4);
  // Without the whole palette to itself a program does not get the first and the last entry
  if (!(palette.caps & DDPCAPS_ALLOW256)) { palette.colors[0] = OPAQUE; palette.colors[PALETTE_SIZE - 1] = WHITE; }
}

export function createPalette(ctx: Context, caps: number, entries: number): number {
  const palette: Palette = { colors: new Uint32Array(PALETTE_SIZE).fill(OPAQUE), caps, references: 1 };
  if (entries) loadEntries(ctx.emu, palette, 0, PALETTE_SIZE, entries);
  return ctx.palettes.create(palette);
}

export function paletteMethods(ctx: () => Context, changed: (palette: Palette) => void) {
  return (get: () => Palette): ComMethods => {
    const { emu } = ctx();
    return {
      0: () => E_NOINTERFACE,
      1: () => ++get().references,
      2: () => Math.max(0, --get().references),
      3: () => { emu.memory.writeU32(emu.readArg(1), get().caps); return DD_OK; },
      4: () => { // GetEntries(this, flags, start, count, entries)
        const start = emu.readArg(2), count = emu.readArg(3), address = emu.readArg(4);
        if (!address || start + count > PALETTE_SIZE) return DDERR_INVALIDPARAMS;
        for (let i = 0; i < count; i++) emu.memory.writeU32(address + i * 4, get().colors[start + i] & ~OPAQUE);
        return DD_OK;
      },
      6: () => { // SetEntries(this, flags, start, count, entries)
        const start = emu.readArg(2), count = emu.readArg(3), address = emu.readArg(4);
        if (!address || start + count > PALETTE_SIZE) return DDERR_INVALIDPARAMS;
        loadEntries(emu, get(), start, count, address);
        changed(get());
        return DD_OK;
      },
    };
  };
}

export function clipperMethods(ctx: () => Context) {
  return (get: () => Clipper): ComMethods => {
    const { emu } = ctx();
    return {
      0: () => E_NOINTERFACE,
      1: () => ++get().references,
      2: () => Math.max(0, --get().references),
      3: () => { // GetClipList(this, rect, list, size)
        const list = emu.readArg(2), sizeAddress = emu.readArg(3);
        const rects = clipRects(emu, get());
        if (!rects) return DDERR_NOCLIPLIST;
        const size = SIZEOF_RGNDATAHEADER + rects.length * SIZEOF_RECT;
        if (list) {
          const bounds = rects.reduce((a, r) => ({
            left: Math.min(a.left, r.left), top: Math.min(a.top, r.top), right: Math.max(a.right, r.right), bottom: Math.max(a.bottom, r.bottom),
          }), rects[0] ?? { left: 0, top: 0, right: 0, bottom: 0 });
          const values = [SIZEOF_RGNDATAHEADER, RDH_RECTANGLES, rects.length, rects.length * SIZEOF_RECT];
          for (const r of [bounds, ...rects]) values.push(r.left, r.top, r.right, r.bottom);
          values.forEach((value, i) => emu.memory.writeU32(list + i * 4, value));
        }
        if (sizeAddress) emu.memory.writeU32(sizeAddress, size);
        return DD_OK;
      },
      4: () => { emu.memory.writeU32(emu.readArg(1), get().hwnd); return DD_OK; },
      6: () => { emu.memory.writeU32(emu.readArg(1), 0); return DD_OK; },
      7: () => { // SetClipList(this, list, flags)
        const list = emu.readArg(1);
        const count = list ? emu.memory.readU32(list + 8) : 0;
        get().rects = list ? Array.from({ length: count }, (_, i) => readRect(emu.memory, list + SIZEOF_RGNDATAHEADER + i * SIZEOF_RECT)) : null;
        return DD_OK;
      },
      8: () => { get().hwnd = emu.readArg(2); return DD_OK; },
    };
  };
}

/** Areas that a clipper lets through; null when it has none set */
export function clipRects(emu: Emulator, clipper: Clipper): Rect[] | null {
  const wnd = clipper.hwnd ? emu.handles.get<WindowInfo>(clipper.hwnd) : null;
  if (!wnd) return clipper.rects;
  const { x, y } = clientOrigin(emu, wnd);
  const { cw, ch } = getClientSize(wnd.style, wnd.hMenu !== 0, wnd.width, wnd.height);
  return [{ left: x, top: y, right: x + cw, bottom: y + ch }];
}
