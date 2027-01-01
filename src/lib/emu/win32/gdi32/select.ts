import type { Emulator } from '../../emulator';
import type { DCInfo, BitmapInfo, PenInfo, BrushInfo } from './types';
import {
  WHITE_BRUSH, LTGRAY_BRUSH, GRAY_BRUSH, DKGRAY_BRUSH, BLACK_BRUSH, NULL_BRUSH,
  WHITE_PEN, BLACK_PEN, NULL_PEN,
  SYSTEM_FONT, OEM_FIXED_FONT, DEFAULT_GUI_FONT, DEFAULT_PALETTE, DC_BRUSH, DC_PEN,
  OBJ_PEN, OBJ_BRUSH, OBJ_DC, OBJ_PAL, OBJ_FONT, OBJ_BITMAP, OBJ_REGION, OBJ_MEMDC, OBJ_METAFILE, OBJ_ENHMETAFILE,
  PS_SOLID, PS_NULL,
} from '../types';
import { STOCK_BASE } from './_helpers';
import { reapplyOffset } from './dc-state';

export function registerSelect(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  // Pre-create stock objects
  const stockBrushes: Record<number, BrushInfo> = {
    [WHITE_BRUSH]: { color: 0xFFFFFF, isNull: false },
    [LTGRAY_BRUSH]: { color: 0xC8D0D4, isNull: false },
    [GRAY_BRUSH]: { color: 0x808080, isNull: false },
    [DKGRAY_BRUSH]: { color: 0x404040, isNull: false },
    [BLACK_BRUSH]: { color: 0x000000, isNull: false },
    [NULL_BRUSH]: { color: 0, isNull: true },
  };

  const stockPens: Record<number, PenInfo> = {
    [WHITE_PEN]: { style: PS_SOLID, width: 1, color: 0xFFFFFF },
    [BLACK_PEN]: { style: PS_SOLID, width: 1, color: 0x000000 },
    [NULL_PEN]: { style: PS_NULL, width: 0, color: 0 },
  };

  /** Pens, brushes and fonts that were deleted while selected: they go when nothing draws with them any more */
  const deleted = new Set<number>();
  const isSelected = (handle: number) => emu.handles.findByType<DCInfo>('dc')
    .some(([, dc]) => dc.selectedPen === handle || dc.selectedBrush === handle || dc.selectedFont === handle);
  const finishDeletion = (handle: number): number => {
    if (deleted.has(handle) && !isSelected(handle)) {
      deleted.delete(handle);
      emu.handles.free(handle);
    }
    return handle;
  };

  gdi32.register('SelectObject', 2, () => {
    const hdc = emu.readArg(0);
    const hObj = emu.readArg(1);
    const dc = emu.handles.get<DCInfo>(hdc);
    if (!dc) return 0;

    const objType = emu.handles.getType(hObj);
    const stockIdx = hObj >= STOCK_BASE ? hObj - STOCK_BASE : -1;

    if (objType === 'bitmap' || stockIdx === -1 && !objType) {
      const bmp = emu.handles.get<BitmapInfo>(hObj);
      if (bmp && bmp.width && bmp.height && bmp.canvas) {
        // In Windows, bitmaps can only be selected into memory (compat) DCs, not window DCs
        if (dc.canvas === emu.canvas) return 0;
        const old = dc.selectedBitmap;
        // Sync DC canvas content back to the old bitmap before deselecting
        if (old) {
          const oldBmp = emu.handles.get<BitmapInfo>(old);
          if (oldBmp && oldBmp.canvas && dc.canvas.width > 0 && dc.canvas.height > 0) {
            oldBmp.canvas.width = dc.canvas.width;
            oldBmp.canvas.height = dc.canvas.height;
            const oldCtx = oldBmp.canvas.getContext('2d')!;
            oldCtx.drawImage(dc.canvas, 0, 0);
            oldBmp.ctx = oldCtx;
          }
        }
        dc.selectedBitmap = hObj;
        dc.monochrome = bmp.monochrome;
        dc.canvas.width = bmp.width;
        dc.canvas.height = bmp.height;
        // Draw the bitmap content onto the DC
        dc.ctx = (dc.canvas as OffscreenCanvas).getContext('2d')!;
        dc.ctx.imageSmoothingEnabled = false;
        dc.ctx.drawImage(bmp.canvas, 0, 0);
        dc.clip = dc.clipSavedAt = undefined; // went with the canvas state
        reapplyOffset(dc);
        return old;
      }
    }

    if (objType === 'pen' || (stockIdx >= 0 && stockPens[stockIdx])) {
      const old = dc.selectedPen;
      dc.selectedPen = hObj;
      return finishDeletion(old);
    }

    if (objType === 'brush' || (stockIdx >= 0 && stockBrushes[stockIdx])) {
      const old = dc.selectedBrush;
      dc.selectedBrush = hObj;
      return finishDeletion(old);
    }

    if (objType === 'font' || (stockIdx >= 0 && (stockIdx >= OEM_FIXED_FONT && stockIdx <= DEFAULT_GUI_FONT))) {
      const old = dc.selectedFont || STOCK_BASE + SYSTEM_FONT;
      dc.selectedFont = hObj;
      return finishDeletion(old);
    }

    if (objType === 'region') return emu.callApi('GDI32.DLL:SelectClipRgn', hdc, hObj);

    return 0;
  });

  gdi32.register('GetStockObject', 1, () => {
    const idx = emu.readArg(0);
    return STOCK_BASE + idx;
  });

  gdi32.register('DeleteObject', 1, () => {
    const hObj = emu.readArg(0);
    if (hObj >= STOCK_BASE) return 1; // don't delete stock objects
    const type = emu.handles.getType(hObj);
    if (type === 'dc') return emu.callApi('GDI32.DLL:DeleteDC', hObj);
    if (!type || !(type in objectTypes)) return 0;
    if (isSelected(hObj)) deleted.add(hObj);
    else emu.handles.free(hObj);
    return 1;
  });

  gdi32.register('UnrealizeObject', 1, () => 1);

  // Helper for stock object lookup
  emu.getStockBrush = (idx: number) => stockBrushes[idx] || null;
  emu.getStockPen = (idx: number) => stockPens[idx] || null;

  const objectTypes: Record<string, number> = {
    pen: OBJ_PEN, brush: OBJ_BRUSH, palette: OBJ_PAL, font: OBJ_FONT, bitmap: OBJ_BITMAP, region: OBJ_REGION,
    metafile: OBJ_METAFILE, enhmetafile: OBJ_ENHMETAFILE,
  };
  gdi32.register('GetObjectType', 1, () => {
    const handle = emu.readArg(0);
    const type = emu.handles.getType(handle);
    if (type === 'dc') {
      const dc = emu.handles.get<DCInfo>(handle)!;
      return dc.hwnd || dc.canvas === emu.canvas ? OBJ_DC : OBJ_MEMDC;
    }
    if (type) return objectTypes[type] ?? 0;
    const stock = handle - STOCK_BASE;
    if (stock < 0) return 0;
    if (stockBrushes[stock] || stock === DC_BRUSH) return OBJ_BRUSH;
    if (stockPens[stock] || stock === DC_PEN) return OBJ_PEN;
    if (stock === DEFAULT_PALETTE) return OBJ_PAL;
    return stock >= OEM_FIXED_FONT && stock <= DEFAULT_GUI_FONT ? OBJ_FONT : 0;
  });

  gdi32.register('GetCurrentObject', 2, () => {
    const hdc = emu.readArg(0);
    const objType = emu.readArg(1);
    const dc = emu.getDC(hdc);
    if (!dc) return 0;
    if (objType === OBJ_PEN) return dc.selectedPen || 0;
    if (objType === OBJ_BRUSH) return dc.selectedBrush || 0;
    if (objType === OBJ_FONT) return dc.selectedFont || STOCK_BASE + SYSTEM_FONT;
    if (objType === OBJ_BITMAP) return dc.selectedBitmap || 0;
    if (objType === OBJ_PAL) return dc.selectedPalette || STOCK_BASE + DEFAULT_PALETTE;
    return 0;
  });
}
