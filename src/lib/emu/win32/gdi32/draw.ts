import { drawingColor } from './monochrome';
import type { Emulator } from '../../emulator';
import type { BitmapInfo } from './types';
import { ALTERNATE, WINDING, OPAQUE } from '../types';
import { toCanvasPoint } from './dc-state';

const BLACKONWHITE = 1;

export function registerDraw(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  gdi32.register('MoveToEx', 4, () => {
    const hdc = emu.readArg(0);
    const x = emu.readArg(1) | 0;
    const y = emu.readArg(2) | 0;
    const prevPtr = emu.readArg(3);

    const dc = emu.getDC(hdc);
    if (!dc) return 0;

    if (prevPtr) {
      emu.memory.writeU32(prevPtr, dc.penPosX);
      emu.memory.writeU32(prevPtr + 4, dc.penPosY);
    }
    dc.penPosX = x;
    dc.penPosY = y;
    return 1;
  });

  gdi32.register('SetPixel', 4, () => {
    const hdc = emu.readArg(0);
    const x = emu.readArg(1) | 0;
    const y = emu.readArg(2) | 0;
    const color = emu.readArg(3);

    const dc = emu.getDC(hdc);
    if (!dc) return 0;

    dc.ctx.fillStyle = drawingColor(dc, color);
    dc.ctx.fillRect(x, y, 1, 1);
    emu.syncDCToCanvas(hdc);
    return color;
  });

  gdi32.register('GetPixel', 3, () => {
    const hdc = emu.readArg(0);
    const x = emu.readArg(1) | 0;
    const y = emu.readArg(2) | 0;

    const dc = emu.getDC(hdc);
    if (!dc) return 0xFFFFFFFF; // CLR_INVALID

    const { x: cx, y: cy } = toCanvasPoint(dc, x, y);
    // If the DC has a selected bitmap, check bounds and read from DIB bits if available
    if (dc.selectedBitmap) {
      const bmp = emu.handles.get<BitmapInfo>(dc.selectedBitmap);
      if (bmp) {
        if (cx < 0 || cx >= bmp.width || cy < 0 || cy >= bmp.height) return 0xFFFFFFFF;
        if (bmp.dibBitsPtr && bmp.dibBpp) {
          const stride = Math.floor((bmp.width * bmp.dibBpp + 31) / 32) * 4;
          const row = bmp.dibTopDown ? cy : bmp.height - 1 - cy;
          if (bmp.dibBpp === 24) {
            const off = bmp.dibBitsPtr + row * stride + cx * 3;
            const b = emu.memory.readU8(off);
            const g = emu.memory.readU8(off + 1);
            const r = emu.memory.readU8(off + 2);
            return r | (g << 8) | (b << 16);
          } else if (bmp.dibBpp === 32) {
            const off = bmp.dibBitsPtr + row * stride + cx * 4;
            const b = emu.memory.readU8(off);
            const g = emu.memory.readU8(off + 1);
            const r = emu.memory.readU8(off + 2);
            return r | (g << 8) | (b << 16);
          }
        }
      }
    }

    // Bounds check to avoid OOM from getImageData with large/negative coordinates
    if (cx < 0 || cy < 0) return 0xFFFFFFFF;
    const canvas = dc.ctx.canvas;
    if (canvas && (cx >= canvas.width || cy >= canvas.height)) return 0xFFFFFFFF;

    try {
      const imgData = dc.ctx.getImageData(cx, cy, 1, 1);
      const [r, g, b] = imgData.data;
      return r | (g << 8) | (b << 16);
    } catch {
      return 0xFFFFFFFF;
    }
  });

  gdi32.register('SetStretchBltMode', 2, () => { // (hdc, mode)
    const dc = emu.getDC(emu.readArg(0)), before = dc?.stretchBltMode ?? BLACKONWHITE;
    if (!dc) return 0;
    dc.stretchBltMode = emu.readArg(1);
    return before;
  });

  gdi32.register('SetPolyFillMode', 2, () => {
    const dc = emu.getDC(emu.readArg(0)), mode = emu.readArg(1);
    if (!dc || (mode !== ALTERNATE && mode !== WINDING)) return 0;
    const old = dc.polyFillMode ?? ALTERNATE;
    dc.polyFillMode = mode;
    return old;
  });
  gdi32.register('GetPolyFillMode', 1, () => emu.getDC(emu.readArg(0))?.polyFillMode ?? ALTERNATE);

  gdi32.register('GetStretchBltMode', 1, () => emu.getDC(emu.readArg(0))?.stretchBltMode ?? BLACKONWHITE);
  gdi32.register('GetTextColor', 1, () => {
    const hdc = emu.readArg(0);
    const dc = emu.getDC(hdc);
    return dc ? dc.textColor : 0;
  });
  gdi32.register('GetBkColor', 1, () => {
    const hdc = emu.readArg(0);
    const dc = emu.getDC(hdc);
    return dc ? dc.bkColor : 0x00FFFFFF;
  });

  gdi32.register('SetBkColor', 2, () => {
    const hdc = emu.readArg(0);
    const color = emu.readArg(1);
    const dc = emu.getDC(hdc);
    if (!dc) return 0;
    const old = dc.bkColor;
    dc.bkColor = color;
    return old;
  });

  gdi32.register('SetTextColor', 2, () => {
    const hdc = emu.readArg(0);
    const color = emu.readArg(1);
    const dc = emu.getDC(hdc);
    if (!dc) return 0;
    const old = dc.textColor;
    dc.textColor = color;
    return old;
  });

  gdi32.register('SetBkMode', 2, () => {
    const hdc = emu.readArg(0);
    const mode = emu.readArg(1);
    const dc = emu.getDC(hdc);
    if (!dc) return 0;
    const old = dc.bkMode;
    dc.bkMode = mode;
    return old;
  });

  gdi32.register('GetBkMode', 1, () => {
    const hdc = emu.readArg(0);
    const dc = emu.getDC(hdc);
    return dc ? dc.bkMode : OPAQUE;
  });

  // LineDDA: enumerate points on a line and call callback for each
  // BOOL LineDDA(int x1, int y1, int x2, int y2, LINEDDAPROC lpProc, LPARAM data)
  gdi32.register('LineDDA', 6, () => {
    const x1 = emu.readArg(0) | 0;
    const y1 = emu.readArg(1) | 0;
    const x2 = emu.readArg(2) | 0;
    const y2 = emu.readArg(3) | 0;
    const lpProc = emu.readArg(4);
    const data = emu.readArg(5);

    // Bresenham's line algorithm
    let dx = Math.abs(x2 - x1);
    let dy = -Math.abs(y2 - y1);
    const sx = x1 < x2 ? 1 : -1;
    const sy = y1 < y2 ? 1 : -1;
    let err = dx + dy;
    let cx = x1, cy = y1;

    while (cx !== x2 || cy !== y2) { // the end is not part of it
      // Call lpProc(x, y, data) — CALLBACK (stdcall, 3 args)
      const savedEsp = emu.cpu.reg[4];
      emu.callWndProc(lpProc, cx, cy, data, 0);
      emu.cpu.reg[4] = savedEsp;
      if (emu.halted) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; cx += sx; }
      if (e2 <= dx) { err += dx; cy += sy; }
    }
    return 1;
  });

  gdi32.register('SetMapperFlags', 2, () => 0);
  gdi32.register('AbortDoc', 1, () => 0);

  // SetPixelV(hdc, x, y, color) — same as SetPixel but returns BOOL
  gdi32.register('SetPixelV', 4, () => {
    const hdc = emu.readArg(0);
    const x = emu.readArg(1) | 0;
    const y = emu.readArg(2) | 0;
    const color = emu.readArg(3);
    const dc = emu.getDC(hdc);
    if (!dc) return 0;
    dc.ctx.fillStyle = drawingColor(dc, color);
    dc.ctx.fillRect(x, y, 1, 1);
    emu.syncDCToCanvas(hdc);
    return 1;
  });
}
