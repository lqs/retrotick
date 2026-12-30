import type { Emulator } from '../../emulator';
import type { DCInfo } from './types';
import type { BitmapInfo } from './types';
import { BLACK_PEN, HORZSIZE_MM, OPAQUE, SYSTEM_FONT, VERTSIZE_MM, WHITE_BRUSH } from '../types';
import { STOCK_BASE, disableSmoothing } from './_helpers';

export function registerDC(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  gdi32.register('CreateCompatibleDC', 1, () => {
    const _hdcRef = emu.readArg(0);
    // Create an OffscreenCanvas with initial 1x1 size
    const canvas = new OffscreenCanvas(1, 1);
    const ctx = canvas.getContext('2d')!;
    disableSmoothing(ctx);
    // Allocate a default 1x1 monochrome bitmap (Windows compat DCs always have one)
    const defBmpCanvas = new OffscreenCanvas(1, 1);
    const defBmp = emu.handles.alloc('bitmap', {
      width: 1, height: 1, canvas: defBmpCanvas,
      ctx: defBmpCanvas.getContext('2d')!, monochrome: true,
    });
    const dc: DCInfo = {
      canvas, ctx, hwnd: 0,
      selectedBitmap: defBmp, selectedPen: STOCK_BASE + BLACK_PEN, selectedBrush: STOCK_BASE + WHITE_BRUSH, selectedFont: STOCK_BASE + SYSTEM_FONT, selectedPalette: 0,
      textColor: 0, bkColor: 0xFFFFFF, bkMode: OPAQUE,
      penPosX: 0, penPosY: 0, rop2: 13,
    };
    return emu.handles.alloc('dc', dc);
  });

  gdi32.register('DeleteDC', 1, () => {
    const hdc = emu.readArg(0);
    // In Windows, drawing into a memory DC writes directly into the selected
    // bitmap (shared storage). Our DC keeps a working copy, so flush it back
    // to the bitmap before destroying the DC — the app may re-select the
    // bitmap into another DC later and expects the drawn content to persist.
    const dc = emu.handles.get<DCInfo>(hdc);
    if (dc && dc.selectedBitmap && dc.canvas !== emu.canvas) {
      const bmp = emu.handles.get<BitmapInfo>(dc.selectedBitmap);
      if (bmp && bmp.canvas && bmp.width === dc.canvas.width && bmp.height === dc.canvas.height) {
        bmp.ctx.drawImage(dc.canvas, 0, 0);
      }
    }
    emu.handles.free(hdc);
    return 1;
  });

  // CreateIC — information context (like CreateDC but read-only)
  /** A DC for the whole screen; there are no other devices */
  const createDeviceDC = (wide: boolean) => (): number => { // (driver, device, port, settings)
    const [driver, device] = [0, 1].map(i => emu.readArg(i)).map(at => !at ? '' : wide ? emu.memory.readUTF16String(at) : emu.memory.readCString(at));
    if (!/^display$/i.test(driver) && !/^\\\\\.\\display/i.test(driver || device)) return 0;
    const canvas = new OffscreenCanvas(1, 1), ctx = canvas.getContext('2d')!;
    disableSmoothing(ctx);
    return emu.handles.alloc('dc', {
      canvas, ctx, hwnd: 0,
      selectedBitmap: 0, selectedPen: STOCK_BASE + BLACK_PEN, selectedBrush: STOCK_BASE + WHITE_BRUSH, selectedFont: STOCK_BASE + SYSTEM_FONT, selectedPalette: 0,
      textColor: 0, bkColor: 0xFFFFFF, bkMode: OPAQUE,
      penPosX: 0, penPosY: 0, rop2: 13,
    } satisfies DCInfo);
  };
  for (const name of ['CreateDC', 'CreateIC']) {
    gdi32.register(`${name}A`, 4, createDeviceDC(false));
    gdi32.register(`${name}W`, 4, createDeviceDC(true));
  }

  gdi32.register('GetDeviceCaps', 2, () => { // (hdc, capability)
    const depth = emu.screenBpp;
    const caps: Record<number, number> = {
      0: 0x4000, 2: 1, // DRIVERVERSION, TECHNOLOGY: DT_RASDISPLAY
      4: HORZSIZE_MM, 6: VERTSIZE_MM, 8: emu.screenWidth, 10: emu.screenHeight, // HORZSIZE, VERTSIZE, HORZRES, VERTRES
      12: depth, 14: 1, 16: -1, 18: -1, 24: -1, // BITSPIXEL, PLANES, NUMBRUSHES, NUMPENS, NUMCOLORS
      28: 0x1FF, 30: 0xFE, 32: 0xFF, 34: 0x7807, 36: 1, 38: 0x7E99, // CURVECAPS, LINECAPS, POLYGONALCAPS, TEXTCAPS, CLIPCAPS, RASTERCAPS
      40: 36, 42: 36, 44: 51, 88: 96, 90: 96, // ASPECTX, ASPECTY, ASPECTXY, LOGPIXELSX, LOGPIXELSY
      108: 24, 116: 60, 117: emu.screenHeight, 118: emu.screenWidth, // COLORRES, VREFRESH, DESKTOPVERTRES, DESKTOPHORZRES
    };
    return caps[emu.readArg(1)] ?? 0;
  });

  const R2_COPYPEN = 13;

  gdi32.register('GetROP2', 1, () => R2_COPYPEN);
  gdi32.register('SetROP2', 2, () => {
    const hdc = emu.readArg(0);
    const mode = emu.readArg(1);
    const dc = emu.getDC(hdc);
    if (!dc) return 0;
    const old = dc.rop2;
    dc.rop2 = mode;
    return old;
  });
  gdi32.register('GetLayout', 1, () => 0); // LTR layout
  gdi32.register('SetLayout', 2, () => 0);
  gdi32.register('GetDCOrgEx', 2, () => {
    const ptr = emu.readArg(1);
    if (ptr) { emu.memory.writeU32(ptr, 0); emu.memory.writeU32(ptr + 4, 0); }
    return 1;
  });

  gdi32.register('SelectClipPath', 2, () => 1);

  gdi32.register('SetColorAdjustment', 2, () => 1);

  gdi32.register('Escape', 5, () => 0);    // not supported
}
