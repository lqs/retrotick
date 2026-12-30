import type { Emulator } from '../../emulator';
import type { BitmapInfo, PenInfo, BrushInfo } from './types';
import { decodeDib } from '../../../pe/decode-dib';
import { hatchPattern } from './brush-fill';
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
    const width = emu.readArg(1);
    const color = emu.readArg(2);
    const pen: PenInfo = { style, width: Math.max(1, width), color };
    return emu.handles.alloc('pen', pen);
  });

  gdi32.register('CreatePenIndirect', 1, () => {
    const ptr = emu.readArg(0);
    // LOGPEN: lopnStyle (UINT), lopnWidth (POINT), lopnColor (COLORREF)
    const style = emu.memory.readU32(ptr);
    const width = Math.max(1, emu.memory.readI32(ptr + 4));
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
    const pen: PenInfo = { style, width: Math.max(1, width), color };
    return emu.handles.alloc('pen', pen);
  });

  const hatched = (style: number, color: number) => emu.handles.alloc('brush', { color, style: BS_HATCHED, isNull: false, patternBitmap: hatchPattern(style, color) });
  gdi32.register('CreateHatchBrush', 2, () => hatched(emu.readArg(0), emu.readArg(1)));

  gdi32.register('SetBrushOrgEx', 4, () => 1);

  gdi32.register('CreatePatternBrush', 1, () => patternBrush(emu.readArg(0)));
  const patternBrush = (handle: number) => {
    const bitmap = emu.handles.get<BitmapInfo>(handle);
    if (!bitmap) return 0;
    const tile = new OffscreenCanvas(bitmap.width, bitmap.height), pixels = new ImageData(new Uint8ClampedArray(readPixels(emu, handle, bitmap)), bitmap.width, bitmap.height);
    tile.getContext('2d')!.putImageData(pixels, 0, 0);
    return emu.handles.alloc('brush', { color: 0xFFFFFF, style: BS_PATTERN, isNull: false, patternBitmap: tile });
  };

  gdi32.register('FixBrushOrgEx', 4, () => 0);
  const dibBrush = () => { // (packed DIB or its handle, use of the color table)
    const at = emu.readArg(0), dib = at && packedDib(emu, at);
    return dib ? emu.handles.alloc('brush', { color: 0xFFFFFF, style: BS_PATTERN, isNull: false, patternBitmap: decodeDib(dib).canvas }) : 0;
  };
  gdi32.register('CreateDIBPatternBrush', 2, dibBrush);
  gdi32.register('CreateDIBPatternBrushPt', 2, dibBrush);

  // GetBrushOrgEx(HDC, LPPOINT) — return brush origin (always 0,0)
  gdi32.register('GetBrushOrgEx', 2, () => {
    const _hdc = emu.readArg(0);
    const lppt = emu.readArg(1);
    if (lppt) {
      emu.memory.writeU32(lppt, 0);     // x
      emu.memory.writeU32(lppt + 4, 0); // y
    }
    return 1;
  });
}
