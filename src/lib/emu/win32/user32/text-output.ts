import type { Emulator } from '../../emulator';
import { scaled, scaleOf } from '../gdi32/scaling';
import { COLOR_GRAYTEXT, SYS_COLORS } from '../types';

// DrawFocusRect, TabbedTextOut and GrayString, drawn with functions of GDI32

const PATINVERT = 0x005A0049;
const BLACK = 0x000000, WHITE = 0xFFFFFF;
const PATTERN_ROWS = 8;
/** Without tab stops of its own a text has one every so many average characters */
const DEFAULT_TAB_CHARACTERS = 8;
const TM_AVERAGE_WIDTH = 20, SIZEOF_TEXTMETRIC = 64;

const scratchBlocks = new WeakMap<Emulator, number>();
function scratchOf(emu: Emulator): number {
  let at = scratchBlocks.get(emu);
  if (at === undefined) scratchBlocks.set(emu, at = emu.allocHeap(SIZEOF_TEXTMETRIC));
  return at;
}

const gdi = (emu: Emulator, name: string, ...args: number[]): number => emu.callApi(`GDI32.DLL:${name}`, ...args);

/** A dotted frame that disappears when it is drawn again */
export function drawFocusRect(emu: Emulator, hdc: number, left: number, top: number, right: number, bottom: number): void {
  if (right <= left || bottom <= top) return;
  const bits = scratchOf(emu);
  for (let row = 0; row < PATTERN_ROWS; row++) emu.memory.writeU16(bits + row * 2, row & 1 ? 0xAA : 0x55);
  const bitmap = gdi(emu, 'CreateBitmap', PATTERN_ROWS, PATTERN_ROWS, 1, 1, bits), brush = gdi(emu, 'CreatePatternBrush', bitmap);
  const text = gdi(emu, 'SetTextColor', hdc, BLACK), back = gdi(emu, 'SetBkColor', hdc, WHITE), old = gdi(emu, 'SelectObject', hdc, brush);
  const width = right - left, height = bottom - top;
  gdi(emu, 'PatBlt', hdc, left, top, width, 1, PATINVERT);
  if (height > 1) gdi(emu, 'PatBlt', hdc, left, bottom - 1, width, 1, PATINVERT);
  if (height > 2) {
    gdi(emu, 'PatBlt', hdc, left, top + 1, 1, height - 2, PATINVERT);
    if (width > 1) gdi(emu, 'PatBlt', hdc, right - 1, top + 1, 1, height - 2, PATINVERT);
  }
  gdi(emu, 'SelectObject', hdc, old);
  gdi(emu, 'SetTextColor', hdc, text);
  gdi(emu, 'SetBkColor', hdc, back);
  gdi(emu, 'DeleteObject', brush);
  gdi(emu, 'DeleteObject', bitmap);
}

export interface TabbedText { hdc: number; address: number; length: number; wide: boolean; stops: number[] }

/** Writes a text, or only measures it when there is no `at`; returns its height and width in one double word */
export function tabbedText(emu: Emulator, { hdc, address, length, wide, stops }: TabbedText, at?: { x: number; y: number; origin: number }): number {
  const scratch = scratchOf(emu), unit = wide ? 2 : 1, x = at?.x ?? 0, origin = at?.origin ?? 0;
  gdi(emu, 'GetTextMetricsA', hdc, scratch);
  const usual = stops.length === 1 && stops[0] ? Math.abs(stops[0]) : emu.memory.readI32(scratch + TM_AVERAGE_WIDTH) * DEFAULT_TAB_CHARACTERS || 1;
  const nextStop = (from: number) => {
    const wanted = stops.length > 1 ? stops.find(stop => origin + Math.abs(stop) > from) : undefined;
    return wanted === undefined ? origin + (Math.floor((from - origin) / usual) + 1) * usual : origin + Math.abs(wanted);
  };
  let right = x, height = 0, start = 0;
  for (let i = 0; i <= length; i++) {
    const tab = i < length && (wide ? emu.memory.readU16(address + i * 2) : emu.memory.readU8(address + i)) === 0x09;
    if (i < length && !tab) continue;
    gdi(emu, wide ? 'GetTextExtentPoint32W' : 'GetTextExtentPoint32A', hdc, address + start * unit, i - start, scratch);
    const width = emu.memory.readI32(scratch);
    height = Math.max(height, emu.memory.readI32(scratch + 4));
    if (at && i > start) gdi(emu, wide ? 'TextOutW' : 'TextOutA', hdc, right, at.y, address + start * unit, i - start);
    right += width;
    if (tab) right = nextStop(right);
    start = i + 1;
  }
  return ((height & 0xFFFF) << 16 | ((right - x) & 0xFFFF)) >>> 0;
}

/** What GrayString does: `draw` writes at the origin of the device context, in the colour of text that is not available */
export function grayed(emu: Emulator, hdc: number, x: number, y: number, draw: () => void): void {
  gdi(emu, 'SaveDC', hdc);
  const dc = emu.getDC(hdc), scale = dc ? scaleOf(dc) : { x: 1, y: 1 };
  gdi(emu, 'OffsetViewportOrgEx', hdc, Math.round(x * scale.x), Math.round(y * scale.y), 0);
  gdi(emu, 'SetTextColor', hdc, SYS_COLORS[COLOR_GRAYTEXT]);
  draw();
  gdi(emu, 'RestoreDC', hdc, -1 >>> 0);
}

export function registerTextOutput(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL'), { memory } = emu;
  user32.register('DrawFocusRect', 2, scaled(emu, '.R', () => { // (hdc, rectangle)
    const [left, top, right, bottom] = [0, 4, 8, 12].map(offset => memory.readI32(emu.readArg(1) + offset));
    drawFocusRect(emu, emu.readArg(0), left, top, right, bottom);
    return 1;
  }));
  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    const lengthOf = (address: number, given: number) => given | 0 ? given : wide ? memory.readUTF16String(address).length : memory.cStringLength(address);
    const read = (hdc: number, address: number, length: number, count: number, stops: number): TabbedText => ({
      hdc, address, length: length === 0xFFFFFFFF ? lengthOf(address, 0) : length, wide,
      stops: Array.from({ length: stops ? count : 0 }, (_, i) => memory.readI32(stops + i * 4)),
    });
    user32.register(`GetTabbedTextExtent${suffix}`, 5, () => { // (hdc, text, length, number of stops, stops)
      const [hdc, text, length, count, stops] = [0, 1, 2, 3, 4].map(i => emu.readArg(i));
      return tabbedText(emu, read(hdc, text, length, count, stops));
    });
    user32.register(`TabbedTextOut${suffix}`, 8, () => { // (hdc, x, y, text, length, number of stops, stops, origin of the stops)
      const [hdc, x, y, text, length, count, stops, origin] = [0, 1, 2, 3, 4, 5, 6, 7].map(i => emu.readArg(i));
      return tabbedText(emu, read(hdc, text, length, count, stops), { x: x | 0, y: y | 0, origin: origin | 0 });
    });
    user32.register(`GrayString${suffix}`, 9, () => { // (hdc, brush, function, data, length, x, y, width, height)
      const [hdc, , callback, data, length, x, y] = [0, 1, 2, 3, 4, 5, 6].map(i => emu.readArg(i)), count = lengthOf(data, callback ? length || 1 : length);
      grayed(emu, hdc, x | 0, y | 0, () => {
        if (callback) emu.callCallback(callback, [hdc, data, length]); else gdi(emu, `TextOut${suffix}`, hdc, 0, 0, data, count);
      });
      return 1;
    });
  }
}
