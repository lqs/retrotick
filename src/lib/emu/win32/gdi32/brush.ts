import type { Emulator } from '../../emulator';
import { bitmapCanvas } from './_helpers';
import type { BitmapInfo, BrushInfo, DCInfo, PenInfo } from './types';
import { decodeDib } from '../../../pe/decode-dib';
import { DIB_PAL_COLORS, PS_GEOMETRIC } from '../types';
import { hatchPattern } from './brush-fill';
import { dibColors } from './dib-colors';
import { packedDib } from './dib-pixels';
import { readPixels } from './get-dibits';

const BS_NULL = 1, BS_HATCHED = 2, BS_PATTERN = 3;

export function registerBrush(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  gdi32.register('CreateSolidBrush', 1, () => {
    const color = emu.readArg(0);
    const brush: BrushInfo = { color, isNull: false };
    return emu.handles.alloc('brush', brush);
  });

  gdi32.register('CreateBrushIndirect', 1, () => {
    const ptr = emu.readArg(0);
    // LOGBRUSH: lbStyle (UINT), lbColor (COLORREF), lbHatch (ULONG_PTR)
    const style = emu.memory.readU32(ptr);
    const color = emu.memory.readU32(ptr + 4);
    if (style === BS_HATCHED) return hatched(emu.memory.readU32(ptr + 8), color);
    if (style === BS_PATTERN) return patternBrush(emu.memory.readU32(ptr + 8));
    const brush: BrushInfo = { color, style, isNull: style === BS_NULL };
    return emu.handles.alloc('brush', brush);
  });

  gdi32.register('CreatePen', 3, () => {
    const style = emu.readArg(0);
    const width = Math.abs(emu.readArg(1) | 0);
    const color = emu.readArg(2);
    const pen: PenInfo = { style, width, color };
    return emu.handles.alloc('pen', pen);
  });

  gdi32.register('CreatePenIndirect', 1, () => {
    const ptr = emu.readArg(0);
    // LOGPEN: lopnStyle (UINT), lopnWidth (POINT), lopnColor (COLORREF)
    const style = emu.memory.readU32(ptr);
    const width = Math.abs(emu.memory.readI32(ptr + 4));
    const color = emu.memory.readU32(ptr + 12);
    const pen: PenInfo = { style, width, color };
    return emu.handles.alloc('pen', pen);
  });

  gdi32.register('ExtCreatePen', 5, () => {
    const style = emu.readArg(0);
    const width = emu.readArg(1);
    const brushPtr = emu.readArg(2);
    // Read LOGBRUSH: lbStyle (DWORD), lbColor (COLORREF), lbHatch (ULONG_PTR)
    const color = brushPtr ? emu.memory.readU32(brushPtr + 4) : 0;
    const count = emu.readArg(3), lengths = emu.readArg(4);
    const dashes = count && lengths ? Array.from({ length: count }, (_, i) => emu.memory.readU32(lengths + i * 4)) : undefined;
    const pen: PenInfo = { style, width: Math.max(1, width), color, cosmetic: !(style & PS_GEOMETRIC), dashes };
    return emu.handles.alloc('pen', pen);
  });

  const hatched = (style: number, color: number) => emu.handles.alloc('brush', { color, style: BS_HATCHED, hatch: style, isNull: false, patternBitmap: hatchPattern(style, color) });
  gdi32.register('CreateHatchBrush', 2, () => hatched(emu.readArg(0), emu.readArg(1)));

  const writeOrigin = (at: number, dc: DCInfo) => {
    if (!at) return;
    emu.memory.writeU32(at, (dc.brushOrgX ?? 0) >>> 0);
    emu.memory.writeU32(at + 4, (dc.brushOrgY ?? 0) >>> 0);
  };
  gdi32.register('SetBrushOrgEx', 4, () => { // (hdc, x, y, old origin)
    const dc = emu.getDC(emu.readArg(0));
    if (!dc) return 0;
    writeOrigin(emu.readArg(3), dc);
    dc.brushOrgX = emu.readArg(1) | 0;
    dc.brushOrgY = emu.readArg(2) | 0;
    return 1;
  });
  gdi32.register('GetBrushOrgEx', 2, () => {
    const dc = emu.getDC(emu.readArg(0));
    if (dc) writeOrigin(emu.readArg(1), dc);
    return dc ? 1 : 0;
  });

  gdi32.register('CreatePatternBrush', 1, () => patternBrush(emu.readArg(0)));
  const patternBrush = (handle: number) => {
    const bitmap = emu.handles.get<BitmapInfo>(handle);
    if (!bitmap) return 0;
    const { canvas: tile, ctx } = bitmapCanvas(bitmap.width, bitmap.height), pixels = new ImageData(new Uint8ClampedArray(readPixels(emu, handle, bitmap)), bitmap.width, bitmap.height);
    ctx.putImageData(pixels, 0, 0);
    return emu.handles.alloc('brush', { color: 0xFFFFFF, style: BS_PATTERN, isNull: false, patternBitmap: tile, monochrome: bitmap.monochrome });
  };

  gdi32.register('FixBrushOrgEx', 4, () => 0);
  const dibBrush = () => { // (packed DIB or its handle, use of the color table)
    const at = emu.readArg(0), dib = at && packedDib(emu, at, 0, dibColors(emu, 0, at, emu.readArg(1)), emu.readArg(1) === DIB_PAL_COLORS);
    return dib ? emu.handles.alloc('brush', { color: 0xFFFFFF, style: BS_PATTERN, isNull: false, patternBitmap: decodeDib(dib).canvas }) : 0;
  };
  gdi32.register('CreateDIBPatternBrush', 2, dibBrush);
  gdi32.register('CreateDIBPatternBrushPt', 2, dibBrush);
}
