import { isSymbolFont, textInFont } from './symbol-fonts';
import { decodeMBCS, encodingOfCodePage, getAnsiCodePage } from '../../memory';
import type { PaletteInfo, DCInfo } from './types';
import { scaleOf } from './scaling';
import { makeFont, type GdiFont, FW_NORMAL } from '../../../gdi';
import type { Emulator } from '../../emulator';

/** Check if a COLORREF uses PALETTEINDEX encoding (0x01000000 | index) */
export function isPaletteIndex(color: number): boolean {
  return (color & 0xFF000000) === 0x01000000;
}

/** Extract the palette index from a PALETTEINDEX COLORREF */
export function getPaletteIdx(color: number): number {
  return color & 0xFFFF;
}

/** Resolve a COLORREF to actual RGB, looking up PALETTEINDEX from the palette if needed */
export function resolveColor(color: number, pal: PaletteInfo | undefined): [number, number, number] {
  if (isPaletteIndex(color) && pal) {
    const idx = getPaletteIdx(color);
    if (idx < pal.count) {
      return [pal.entries[idx * 4], pal.entries[idx * 4 + 1], pal.entries[idx * 4 + 2]];
    }
    return [0, 0, 0];
  }
  return [color & 0xFF, (color >> 8) & 0xFF, (color >> 16) & 0xFF];
}

export function colorToCSS(bgr: number): string {
  const r = bgr & 0xFF;
  const g = (bgr >> 8) & 0xFF;
  const b = (bgr >> 16) & 0xFF;
  return `rgb(${r},${g},${b})`;
}

export function colorToRGB(bgr: number): [number, number, number] {
  return [bgr & 0xFF, (bgr >> 8) & 0xFF, (bgr >> 16) & 0xFF];
}

/** Ensure DC has a palette index buffer allocated, matching the canvas size */
export function ensurePalIndexBuf(dc: DCInfo): Uint8Array {
  const w = dc.canvas.width || 1;
  const h = dc.canvas.height || 1;
  const size = w * h;
  if (!dc.palIndexBuf || dc.palIndexBuf.length !== size) {
    dc.palIndexBuf = new Uint8Array(size);
  }
  return dc.palIndexBuf;
}

/** Re-render all palette-indexed pixels on a DC using the current palette colors */
export function refreshPalettePixels(dc: DCInfo, pal: PaletteInfo): void {
  const buf = dc.palIndexBuf;
  if (!buf) return;
  const w = dc.canvas.width || 1;
  const h = dc.canvas.height || 1;
  if (buf.length !== w * h) return;

  const imgData = dc.ctx.getImageData(0, 0, w, h);
  const px = imgData.data;
  let changed = false;
  for (let i = 0; i < buf.length; i++) {
    const idx = buf[i];
    if (idx === 0) continue; // 0 means not palette-indexed (or index 0 - see below)
    // We store index+1 so that 0 means "no palette pixel"
    const palIdx = idx - 1;
    if (palIdx < pal.count) {
      const off = i * 4;
      const r = pal.entries[palIdx * 4];
      const g = pal.entries[palIdx * 4 + 1];
      const b = pal.entries[palIdx * 4 + 2];
      if (px[off] !== r || px[off + 1] !== g || px[off + 2] !== b) {
        px[off] = r; px[off + 1] = g; px[off + 2] = b; px[off + 3] = 255;
        changed = true;
      }
    }
  }
  if (changed) dc.ctx.putImageData(imgData, 0, 0);
}

// Stock object handles (fixed IDs)
export const STOCK_BASE = 0x80000000;

/** What a bitmap is drawn on. It stays in memory: reading pixels back from the graphics processor takes longer than to draw them */
export function bitmapCanvas(width: number, height: number): { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D } {
  const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  disableSmoothing(ctx);
  return { canvas, ctx };
}

/** Disable anti-aliasing on a 2D context for pixel-perfect GDI rendering */
export function disableSmoothing(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D): void {
  ctx.imageSmoothingEnabled = false;
}

/** Code pages of the font character sets that have one of their own */
const CHARSET_CODE_PAGES: Record<number, number> = {
  128: 932, 129: 949, 130: 1361, 134: 936, 136: 950, 161: 1253, 162: 1254, 163: 1258, 177: 1255, 178: 1256, 186: 1257, 204: 1251, 222: 874, 238: 1250,
};

/** Code page of the text that a font is for */
export const codePageOfCharset = (charset = 0): number => CHARSET_CODE_PAGES[charset] ?? getAnsiCodePage();

/** The character set that a code page belongs to; 0 (ANSI) for the Western one */
export const charsetOfCodePage = (codePage: number): number => Number(Object.keys(CHARSET_CODE_PAGES).find(charset => CHARSET_CODE_PAGES[Number(charset)] === codePage) ?? 0);

/** Read text for output with the ANSI functions: its bytes are in the code page of the selected font's character set */
export function readTextA(emu: Emulator, hdc: number, address: number, count: number): string {
  const font = emu.handles.get<{ charset?: number; faceName?: string }>(emu.getDC(hdc)?.selectedFont ?? 0), bytes = emu.memory.slice(address, count), face = font?.faceName ?? '';
  if (isSymbolFont(face)) return textInFont(String.fromCharCode(...bytes), face);
  return decodeMBCS(bytes, encodingOfCodePage(CHARSET_CODE_PAGES[font?.charset ?? 0]));
}

/** The same for the Unicode functions */
export function readTextW(emu: Emulator, hdc: number, address: number, count: number): string {
  let text = '';
  for (let i = 0; i < count; i++) text += String.fromCharCode(emu.memory.readU16(address + i * 2));
  return textInFont(text, emu.handles.get<{ faceName?: string }>(emu.getDC(hdc)?.selectedFont ?? 0)?.faceName ?? '');
}

/** Pull the GdiFont currently selected into the supplied HDC. Falls back to
 *  the GDI default (Tahoma 13 px) when no font is selected or the handle
 *  has no recognisable LOGFONT-shaped fields. Shared between the x86 GDI
 *  emulation and any other consumer that wants identical font behaviour. */
export function getDCFont(emu: Emulator, hdc: number): GdiFont {
  const dc = emu.getDC(hdc);
  if (!dc) return makeFont();
  const stored = emu.handles.get<{
    height?: number; weight?: number; italic?: boolean;
    underline?: boolean; strikeout?: boolean; faceName?: string; charset?: number;
  }>(dc.selectedFont);
  if (!stored) return makeFont({ onBitmap: true, codePage: getAnsiCodePage() });
  let height = stored.height ?? -13;
  // The size is in logical units, but stock fonts have the same size at every scale
  const scale = dc.selectedFont < STOCK_BASE ? Math.abs(scaleOf(dc).y) : 1;
  if (height && scale !== 1) height = Math.sign(height) * Math.max(1, Math.round(Math.abs(height) * scale));
  return makeFont({
    height,
    weight: stored.weight ?? FW_NORMAL,
    italic: !!stored.italic,
    underline: !!stored.underline,
    strikeout: !!stored.strikeout,
    faceName: stored.faceName || 'Tahoma',
    charset: stored.charset,
    codePage: codePageOfCharset(stored.charset),
    onBitmap: true,
  });
}

