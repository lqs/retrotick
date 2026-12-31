import type { Emulator } from '../../emulator';
import type { BitmapInfo, BrushInfo, PaletteInfo, PenInfo } from './types';
import { encodeMBCS, getAnsiCodePage } from '../../memory';
import type { GdiFont } from '../../../gdi';
import { FW_NORMAL } from '../../../gdi/font';
import { BLACK_PEN, DEFAULT_GUI_FONT, OEM_FIXED_FONT, SYSTEM_FIXED_FONT, ANSI_FIXED_FONT, WHITE_PEN } from '../types';
import { deviceDepth } from '../../device-palette';
import { charsetOfCodePage, STOCK_BASE } from './_helpers';

const SIZEOF_BITMAP = 24, SIZEOF_DIBSECTION = 84, SIZEOF_LOGPEN = 16, SIZEOF_LOGBRUSH = 12, SIZEOF_BITMAPINFOHEADER = 40;
const LF_FACE = 28, LF_FACESIZE = 32;
const BS_SOLID = 0, BS_NULL = 1, BS_PATTERN = 3;

/** The font that a stock handle stands for */
export function stockFont(handle: number): GdiFont | null {
  const stock = handle - STOCK_BASE;
  if (stock < OEM_FIXED_FONT || stock > DEFAULT_GUI_FONT) return null;
  const fixed = stock === OEM_FIXED_FONT || stock === ANSI_FIXED_FONT || stock === SYSTEM_FIXED_FONT;
  return {
    height: -13, weight: FW_NORMAL, italic: false, underline: false, strikeout: false,
    faceName: fixed ? 'Courier New' : 'Tahoma', charset: charsetOfCodePage(getAnsiCodePage()),
  };
}

/** GetObject: the description that an object was made from */
export function registerGetObject(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { memory } = emu;

  const describeBitmap = (bitmap: BitmapInfo, room: number): Uint8Array => {
    const depth = bitmap.monochrome ? 1 : bitmap.dibBpp || deviceDepth(emu), align = bitmap.dibBitsPtr ? 32 : 16;
    const line = Math.ceil((bitmap.width * depth) / align) * (align / 8);
    const section = bitmap.dibBitsPtr && room >= SIZEOF_DIBSECTION;
    const view = new DataView(new ArrayBuffer(section ? SIZEOF_DIBSECTION : SIZEOF_BITMAP));
    [0, bitmap.width, bitmap.height, line].forEach((value, i) => view.setUint32(i * 4, value, true));
    view.setUint16(16, 1, true);
    view.setUint16(18, depth, true);
    view.setUint32(20, bitmap.dibBitsPtr ?? 0, true);
    if (section) {
      [SIZEOF_BITMAPINFOHEADER, bitmap.width, bitmap.height].forEach((value, i) => view.setUint32(SIZEOF_BITMAP + i * 4, value, true));
      view.setUint16(SIZEOF_BITMAP + 12, 1, true);
      view.setUint16(SIZEOF_BITMAP + 14, depth, true);
      view.setUint32(SIZEOF_BITMAP + 20, line * bitmap.height, true);
      bitmap.dibMasks?.forEach((mask, i) => view.setUint32(SIZEOF_BITMAP + SIZEOF_BITMAPINFOHEADER + i * 4, mask, true));
    }
    return new Uint8Array(view.buffer);
  };
  const words = (...values: number[]) => new Uint8Array(Uint32Array.from(values).buffer);

  const getObject = (wide: boolean) => () => { // (object, size, buffer)
    const handle = emu.readArg(0), room = emu.readArg(1), buffer = emu.readArg(2), type = emu.handles.getType(handle);
    let described: Uint8Array | null = null;
    const font = type === 'font' ? emu.handles.get<GdiFont>(handle) : stockFont(handle);
    if (type === 'bitmap') described = describeBitmap(emu.handles.get<BitmapInfo>(handle)!, room);
    else if (font) {
      const size = LF_FACE + LF_FACESIZE * (wide ? 2 : 1);
      described = new Uint8Array(size);
      const view = new DataView(described.buffer), name = font.faceName.slice(0, LF_FACESIZE - 1);
      [font.height, 0, 0, 0, font.weight].forEach((value, i) => view.setInt32(i * 4, value, true));
      described.set([Number(font.italic), Number(font.underline), Number(font.strikeout), font.charset ?? 0], 20);
      if (wide) [...name].forEach((char, i) => view.setUint16(LF_FACE + i * 2, char.charCodeAt(0), true));
      else described.set(encodeMBCS(name).subarray(0, LF_FACESIZE - 1), LF_FACE);
    } else if (type === 'pen' || handle === STOCK_BASE + BLACK_PEN || handle === STOCK_BASE + WHITE_PEN) {
      const pen = emu.getPen(handle) as PenInfo;
      described = words(pen.style, pen.width, 0, pen.color).subarray(0, SIZEOF_LOGPEN);
    } else if (type === 'palette') {
      described = words(emu.handles.get<PaletteInfo>(handle)!.count).subarray(0, 2);
    } else {
      const brush = emu.getBrush(handle) as BrushInfo | null;
      if (brush) described = words(brush.isNull ? BS_NULL : brush.style ?? (brush.patternBitmap ? BS_PATTERN : BS_SOLID), brush.color, 0).subarray(0, SIZEOF_LOGBRUSH);
    }
    if (!described || !buffer) return described?.length ?? 0;
    const part = described.subarray(0, room);
    memory.copyFrom(buffer, part);
    return part.length;
  };
  gdi32.register('GetObjectA', 3, getObject(false));
  gdi32.register('GetObjectW', 3, getObject(true));
}
