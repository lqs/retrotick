import type { Emulator } from '../emulator';
import { emuCallProc16 } from '../emu-exec16';
import { deviceCaps } from '../device-caps';
import { deviceDepth } from '../device-palette';
import { SIMPLEREGION } from '../win32/types';
import { fontsToEnumerate, TRUETYPE_FONTTYPE } from '../win32/gdi32/font-enum';
import { registerGdiStructures } from './gdi-structures';
import { registerSharedGdi } from './shared-gdi';
import { Scratch } from './shared';

/** Version of the display driver */
const WINDOWS_3 = 0x0300;
const GDI_ERROR = 0xFFFFFFFF, ABSOLUTE = 1, AD_COUNTERCLOCKWISE = 1;
const TT_AVAILABLE = 1, TT_ENABLED = 2, SIZEOF_RASTERIZER_STATUS = 6, LANG_ENGLISH_US = 0x409;
const PERCENT_FREE = 90;

/** Functions that only give an answer: ordinal, name, bytes of arguments, result */
const ANSWERS: [ordinal: number, name: string, bytes: number, result: number][] = [
  [5, 'SetRelAbs', 4, ABSOLUTE], [38, 'Escape', 14, 0], [71, 'EnumObjects', 12, 0], [73, 'ExcludeVisRect', 10, SIMPLEREGION], [86, 'GetRelAbs', 2, ABSOLUTE],
  [98, 'IntersectVisRect', 10, SIMPLEREGION], [102, 'OffsetVisRgn', 6, SIMPLEREGION], [105, 'SelectVisRgn', 4, SIMPLEREGION], [117, 'SetDCOrg', 6, 0],
  [121, 'Death', 2, 1], [122, 'Resurrection', 14, 1], [123, 'PlayMetaFile', 4, 1], [124, 'GetMetaFile', 4, 0], [125, 'CreateMetaFile', 4, 0],
  [126, 'CloseMetaFile', 2, 0], [127, 'DeleteMetaFile', 2, 1], [129, 'SaveVisRgn', 2, 1], [130, 'RestoreVisRgn', 2, SIMPLEREGION],
  [131, 'InquireVisRgn', 2, 0], [132, 'SetEnvironment', 10, 0], [133, 'GetEnvironment', 10, 0], [151, 'CopyMetaFile', 6, 0], [155, 'QueryAbort', 4, 1],
  [159, 'GetMetaFileBits', 2, 0], [160, 'SetMetaFileBits', 2, 0], [173, 'GetClipRgn', 2, 0], [175, 'EnumMetaFile', 12, 1], [176, 'PlayMetaFileRecord', 12, 1],
  [179, 'GetDCState', 2, 0], [180, 'SetDCState', 4, 0], [190, 'SetDCHook', 10, 1], [191, 'GetDCHook', 6, 0], [192, 'SetHookFlags', 4, 0],
  [193, 'SetBoundsRect', 8, 0], [194, 'GetBoundsRect', 8, 0], [196, 'SetMetaFileBitsBetter', 2, 0], [308, 'GetOutlineTextMetrics', 8, 0],
  [309, 'GetGlyphOutline', 22, GDI_ERROR], [310, 'CreateScalableFontResource', 14, 0], [311, 'GetFontData', 18, GDI_ERROR], [332, 'GetKerningPairs', 8, 0],
  [353, 'GetAspectRatioFilter', 2, 0], [365, 'RealizeDefaultPalette', 2, 0], [377, 'StartDoc', 6, 1], [381, 'SetAbortProc', 6, 1], [382, 'AbortDoc', 2, 1],
  [400, 'FastWindowFrame', 14, 1], [403, 'GdiInit2', 4, 1], [405, 'FinalGdiInit', 2, 1], [410, 'IsValidMetaFile', 2, 0], [461, 'SetObjectOwner', 4, 1],
  [511, 'AbortPath', 2, 0], [512, 'BeginPath', 2, 0], [513, 'CloseFigure', 2, 0], [514, 'EndPath', 2, 0], [515, 'FillPath', 2, 0], [516, 'FlattenPath', 2, 0],
  [517, 'GetPath', 12, -1], [518, 'PathToRegion', 2, 0], [519, 'SelectClipPath', 4, 0], [520, 'StrokeAndFillPath', 2, 0], [521, 'StrokePath', 2, 0],
  [522, 'WidenPath', 2, 0], [524, 'GetArcDirection', 2, AD_COUNTERCLOCKWISE], [525, 'SetArcDirection', 4, AD_COUNTERCLOCKWISE],
  [607, 'GetRegionData', 10, 0], [609, 'GdiFreeResources', 4, PERCENT_FREE], [612, 'GetTextCharset', 2, 0], [616, 'GetFontLanguageInfo', 2, 0], [1000, 'SetLayout', 6, 0],
];

/** LOGFONT and the names after it (full name, style), then a TEXTMETRIC */
const LF_FACE = 18, LF_FACESIZE = 32, LF_FULLFACESIZE = 64, SIZEOF_ENUMLOGFONT = LF_FACE + LF_FACESIZE + LF_FULLFACESIZE + LF_FACESIZE, SIZEOF_NEWTEXTMETRIC = 41;
const LF_WEIGHT = 8, LF_CHARSET = 13, LF_PITCH = 17;
const HEIGHT = 16, ASCENT = 13, AVERAGE_WIDTH = 7, MAX_WIDTH = 14, DPI = 96, FW_NORMAL = 400;

export function registerWin16Gdi(emu: Emulator): void {
  const gdi = emu.registerModule16('GDI'), { memory } = emu, scratch = new Scratch(emu);
  for (const [ordinal, name, bytes, result] of ANSWERS) gdi.register(name, bytes, () => result, ordinal);
  registerSharedGdi(emu, gdi, scratch);
  registerGdiStructures(emu, gdi, scratch);

  gdi.register('GetDeviceCaps', 4, () => { // (hdc, capability)
    const [, index] = emu.readPascalArgs16([2, 2]);
    return deviceCaps(emu, index, WINDOWS_3, deviceDepth(emu));
  }, 80);

  gdi.register('GetDCOrg', 2, () => {
    const dc = emu.getDC(emu.readArg16(0));
    if (!dc?.hwnd) return 0;
    const { x, y } = emu.originOnScreen(dc.hwnd);
    return ((y << 16) | (x & 0xFFFF)) >>> 0;
  }, 79);

  gdi.register('MulDiv', 6, () => {
    const [number, numerator, denominator] = emu.readPascalArgs16([2, 2, 2]).map(value => value << 16 >> 16);
    const result = denominator ? Math.round(number * numerator / denominator) : -1;
    return (Math.abs(result) > 0x7FFF ? -1 : result) & 0xFFFF;
  }, 128);

  gdi.register('LineDDA', 16, () => { // (x1, y1, x2, y2, callback, data): the callback gets every point but the last
    const [x1, y1, x2, y2, callback, data] = emu.readPascalArgs16([2, 2, 2, 2, 4, 4]).map((value, i) => (i < 4 ? value << 16 >> 16 : value));
    const dx = Math.abs(x2 - x1), dy = Math.abs(y2 - y1), stepX = Math.sign(x2 - x1), stepY = Math.sign(y2 - y1);
    for (let x = x1, y = y1, rest = dx - dy; (x !== x2 || y !== y2) && !emu.halted;) {
      emuCallProc16(emu, callback, [[x, 2], [y, 2], [data, 4]]);
      const twice = 2 * rest;
      if (twice > -dy) { rest -= dy; x += stepX; }
      if (twice < dx) { rest += dx; y += stepY; }
    }
    return 0;
  }, 100);

  /** EnumFonts and its successors: (hdc, name, callback, data) */
  const enumerate = (wanted: string, callback: number, data: number): number => {
    let result = 1;
    const at = emu.allocHeap(SIZEOF_ENUMLOGFONT + SIZEOF_NEWTEXTMETRIC), metric = at + SIZEOF_ENUMLOGFONT;
    for (const { face, pitch, charset } of fontsToEnumerate(emu, wanted)) {
      memory.fill(at, SIZEOF_ENUMLOGFONT + SIZEOF_NEWTEXTMETRIC, 0);
      memory.writeU16(at, HEIGHT);
      memory.writeU16(at + 2, AVERAGE_WIDTH);
      memory.writeU16(at + LF_WEIGHT, FW_NORMAL);
      memory.writeU8(at + LF_CHARSET, charset);
      memory.writeU8(at + LF_PITCH, pitch.font);
      memory.writeCString(at + LF_FACE, face);
      memory.writeCString(at + LF_FACE + LF_FACESIZE, face);
      memory.writeCString(at + LF_FACE + LF_FACESIZE + LF_FULLFACESIZE, 'Regular');
      [HEIGHT, ASCENT, HEIGHT - ASCENT, 0, 0, AVERAGE_WIDTH, MAX_WIDTH, FW_NORMAL].forEach((value, i) => memory.writeU16(metric + i * 2, value));
      memory.copyFrom(metric + 19, Uint8Array.of(0x20, 0xFF, 0x3F, 0x20, pitch.metric, charset)); // first, last, default, break character
      [0, DPI, DPI].forEach((value, i) => memory.writeU16(metric + 25 + i * 2, value));
      result = emuCallProc16(emu, callback, [[at, 4], [metric, 4], [TRUETYPE_FONTTYPE, 2], [data, 4]]) & 0xFFFF;
      if (!result) break;
    }
    return result;
  };
  for (const [ordinal, name] of [[70, 'EnumFonts'], [330, 'EnumFontFamilies']] as const) {
    gdi.register(name, 14, () => {
      const [, face, callback, data] = emu.readPascalArgs16([2, 4, 4, 4]);
      return enumerate(face ? memory.readCString(face) : '', callback, data);
    }, ordinal);
  }
  gdi.register('EnumFontFamiliesEx', 18, () => {
    const [, logFont, callback, data] = emu.readPascalArgs16([2, 4, 4, 4, 4]);
    return enumerate(logFont ? memory.readCString(logFont + LF_FACE) : '', callback, data);
  }, 613);

  gdi.register('IsGDIObject', 2, () => (['pen', 'brush', 'font', 'bitmap', 'region', 'palette', 'dc'].includes(emu.handles.getType(emu.readArg16(0)) ?? '') ? 1 : 0), 462);
  gdi.register('GetRasterizerCaps', 6, () => { // (RASTERIZER_STATUS, size)
    const [at, size] = emu.readPascalArgs16([4, 2]);
    const status = Uint8Array.from([SIZEOF_RASTERIZER_STATUS, TT_AVAILABLE | TT_ENABLED, LANG_ENGLISH_US].flatMap(value => [value & 0xFF, value >> 8]));
    if (at) memory.copyFrom(at, status.subarray(0, size));
    return 1;
  }, 313);
  gdi.register('ResetDC', 6, () => emu.readPascalArgs16([2, 4])[0], 376);
  gdi.register('GetCurLogFont', 2, () => emu.getDC(emu.readArg16(0))?.selectedFont ?? 0, 411);
  gdi.register('GetAspectRatioFilterEx', 6, () => {
    const [, at] = emu.readPascalArgs16([2, 4]);
    if (at) memory.writeU32(at, 0);
    return 1;
  }, 486);
  gdi.register('SetDIBColorTable', 10, () => emu.callApi('GDI32.DLL:SetDIBColorTable', ...emu.readPascalArgs16([2, 2, 2, 4])), 602);
  gdi.register('GetDIBColorTable', 10, () => emu.callApi('GDI32.DLL:GetDIBColorTable', ...emu.readPascalArgs16([2, 2, 2, 4])), 603);
  gdi.register('SetSolidBrush', 6, () => {
    const [handle, color] = emu.readPascalArgs16([2, 4]), brush = emu.getBrush(handle);
    if (brush) brush.color = color;
    return brush ? 1 : 0;
  }, 604);
}
