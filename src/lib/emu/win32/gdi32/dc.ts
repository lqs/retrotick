import type { Emulator } from '../../emulator';
import type { DCInfo } from './types';
import { deviceCaps } from '../../device-caps';
import { BLACK_PEN, OPAQUE, SYSTEM_FONT, WHITE_BRUSH } from '../types';
import { STOCK_BASE, bitmapCanvas, disableSmoothing } from './_helpers';
import { leaveBitmap } from './dc-state';

/** Version of the display driver, 4.0 */
const WINDOWS_NT = 0x4000;

export function registerDC(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  gdi32.register('CreateCompatibleDC', 1, () => {
    const _hdcRef = emu.readArg(0);
    // Until another one is selected there is a monochrome bitmap of one pixel
    const { canvas, ctx } = bitmapCanvas(1, 1), defBmp = emu.handles.alloc('bitmap', { width: 1, height: 1, canvas, ctx, monochrome: true });
    const dc: DCInfo = {
      canvas, ctx, hwnd: 0, monochrome: true,
      selectedBitmap: defBmp, selectedPen: STOCK_BASE + BLACK_PEN, selectedBrush: STOCK_BASE + WHITE_BRUSH, selectedFont: STOCK_BASE + SYSTEM_FONT, selectedPalette: 0,
      textColor: 0, bkColor: 0xFFFFFF, bkMode: OPAQUE,
      penPosX: 0, penPosY: 0, rop2: 13,
    };
    return emu.handles.alloc('dc', dc);
  });

  gdi32.register('DeleteDC', 1, () => {
    const hdc = emu.readArg(0);
    const dc = emu.handles.get<DCInfo>(hdc);
    if (dc?.selectedBitmap) leaveBitmap(emu, dc);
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

  gdi32.register('GetDeviceCaps', 2, () => // (hdc, capability)
    deviceCaps(emu, emu.readArg(1), WINDOWS_NT, emu.screenBpp));

  gdi32.register('GetROP2', 1, () => emu.getDC(emu.readArg(0))?.rop2 ?? 0);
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

  gdi32.register('SetColorAdjustment', 2, () => 1);

  gdi32.register('Escape', 5, () => 0);    // not supported
}
