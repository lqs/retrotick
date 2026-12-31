import type { Emulator, Win16Module } from '../emulator';
import { registerShared, type Scratch, type Shared } from './shared';

// GDI functions whose work is done by GDI32

const RETURNING_VALUE: Shared[] = [
  [1, 'SetBkColor', 'hd'], [2, 'SetBkMode', 'hw'], [3, 'SetMapMode', 'hw'], [4, 'SetROP2', 'hw'], [6, 'SetPolyFillMode', 'hw'],
  [7, 'SetStretchBltMode', 'hw'], [8, 'SetTextCharacterExtra', 'hs'], [9, 'SetTextColor', 'hd'], [10, 'SetTextJustification', 'hss'],
  [19, 'LineTo', 'hss'], [21, 'ExcludeClipRect', 'hssss'], [22, 'IntersectClipRect', 'hssss'],
  [23, 'Arc', 'hssssssss'], [24, 'Ellipse', 'hssss'], [25, 'FloodFill', 'hssd'], [26, 'Pie', 'hssssssss'], [27, 'Rectangle', 'hssss'],
  [28, 'RoundRect', 'hssssss'], [29, 'PatBlt', 'hssssd'], [30, 'SaveDC', 'h'], [31, 'SetPixel', 'hssd'], [32, 'OffsetClipRgn', 'hss'],
  [33, 'TextOut', 'hsspw', 'TextOutA'], [34, 'BitBlt', 'hsssshssd'], [35, 'StretchBlt', 'hsssshssssd'],
  [36, 'Polygon', 'hPw'], [37, 'Polyline', 'hPw'], [39, 'RestoreDC', 'hs'],
  [40, 'FillRgn', 'hhh'], [41, 'FrameRgn', 'hhhss'], [42, 'InvertRgn', 'hh'], [43, 'PaintRgn', 'hh'], [44, 'SelectClipRgn', 'hh'],
  [47, 'CombineRgn', 'hhhw'], [67, 'DPtoLP', 'hQw'], [68, 'DeleteDC', 'h'], [69, 'DeleteObject', 'h'], [72, 'EqualRgn', 'hh'],
  [74, 'GetBitmapBits', 'hdp'], [75, 'GetBkColor', 'h'], [76, 'GetBkMode', 'h'], [77, 'GetClipBox', 'hr'], [81, 'GetMapMode', 'h'],
  [83, 'GetPixel', 'hss'], [84, 'GetPolyFillMode', 'h'], [85, 'GetROP2', 'h'], [88, 'GetStretchBltMode', 'h'],
  [89, 'GetTextCharacterExtra', 'h'], [90, 'GetTextColor', 'h'], [92, 'GetTextFace', 'hwp', 'GetTextFaceA'],
  [99, 'LPtoDP', 'hQw'], [101, 'OffsetRgn', 'hss'], [103, 'PtVisible', 'hss'], [104, 'RectVisible', 'hR'], [106, 'SetBitmapBits', 'hdp'],
  [119, 'AddFontResource', 'p', 'AddFontResourceA'], [134, 'GetRgnBox', 'hr'], [136, 'RemoveFontResource', 'p', 'RemoveFontResourceA'],
  [150, 'UnrealizeObject', 'h'], [154, 'GetNearestColor', 'hd'], [161, 'PtInRegion', 'hss'], [172, 'SetRectRgn', 'hssss'], [181, 'RectInRegion', 'hR'],
  [345, 'GetTextAlign', 'h'], [346, 'SetTextAlign', 'hw'], [348, 'Chord', 'hssssssss'], [349, 'SetMapperFlags', 'hd'],
  [362, 'GDIRealizePalette', 'h', 'RealizePalette'], [363, 'GetPaletteEntries', 'hwwp'], [364, 'SetPaletteEntries', 'hwwp'], [366, 'UpdateColors', 'h'],
  [367, 'AnimatePalette', 'hwwp'], [368, 'ResizePalette', 'hw'], [370, 'GetNearestPaletteIndex', 'hd'], [372, 'ExtFloodFill', 'hssdw'],
  [373, 'SetSystemPaletteUse', 'hw'], [374, 'GetSystemPaletteUse', 'h'], [375, 'GetSystemPaletteEntries', 'hwwp'],
  [378, 'EndDoc', 'h'], [379, 'StartPage', 'h'], [380, 'EndPage', 'h'],
  [439, 'StretchDIBits', 'hssssssssppwd'], [440, 'SetDIBits', 'hhwwppw'], [441, 'GetDIBits', 'hhwwppw'], [443, 'SetDIBitsToDevice', 'hsswwsswwppw'],
  [465, 'RectVisible_Ehh', 'hR', 'RectVisible'], [466, 'RectInRegion_Ehh', 'hR', 'RectInRegion'],
  [468, 'GetBitmapDimensionEx', 'ho'], [469, 'GetBrushOrgEx', 'ho'], [470, 'GetCurrentPositionEx', 'ho'], [471, 'GetTextExtentPoint', 'hpwo', 'GetTextExtentPointA'],
  [472, 'GetViewportExtEx', 'ho'], [473, 'GetViewportOrgEx', 'ho'], [474, 'GetWindowExtEx', 'ho'], [475, 'GetWindowOrgEx', 'ho'],
  [476, 'OffsetViewportOrgEx', 'hsso'], [477, 'OffsetWindowOrgEx', 'hsso'], [478, 'SetBitmapDimensionEx', 'hsso'], [479, 'SetViewportExtEx', 'hsso'],
  [480, 'SetViewportOrgEx', 'hsso'], [481, 'SetWindowExtEx', 'hsso'], [482, 'SetWindowOrgEx', 'hsso'], [483, 'MoveToEx', 'hsso'],
  [484, 'ScaleViewportExtEx', 'hsssso'], [485, 'ScaleWindowExtEx', 'hsssso'],
  [502, 'PolyBezier', 'hPw'], [503, 'PolyBezierTo', 'hPw'], [508, 'ExtSelectClipRgn', 'hhw'],
];

const RETURNING_HANDLE: Shared[] = [
  [45, 'SelectObject', 'hh'], [48, 'CreateBitmap', 'wwwwp'], [51, 'CreateCompatibleBitmap', 'hww'], [52, 'CreateCompatibleDC', 'h'],
  [53, 'CreateDC', 'pppp', 'CreateDCA'], [54, 'CreateEllipticRgn', 'ssss'], [55, 'CreateEllipticRgnIndirect', 'R'],
  [56, 'CreateFont', 'sssswwwwwwwwwp', 'CreateFontA'], [58, 'CreateHatchBrush', 'wd'], [60, 'CreatePatternBrush', 'h'], [61, 'CreatePen', 'wsd'],
  [63, 'CreatePolygonRgn', 'Pww'], [64, 'CreateRectRgn', 'ssss'], [65, 'CreateRectRgnIndirect', 'R'], [66, 'CreateSolidBrush', 'd'],
  [87, 'GetStockObject', 'w'], [153, 'CreateIC', 'pppp', 'CreateICA'], [156, 'CreateDiscardableBitmap', 'hww'],
  [360, 'CreatePalette', 'p'], [361, 'GDISelectPalette', 'hhw', 'SelectPalette'], [442, 'CreateDIBitmap', 'hpdppw'],
  [444, 'CreateRoundRectRgn', 'ssssss'], [489, 'CreateDIBSection', 'hpwpdd'], [529, 'CreateHalftonePalette', 'h'],
];

/** These return x and y in one double word, where GDI32 fills a POINT or SIZE */
const RETURNING_PAIR: Shared[] = [
  [11, 'SetWindowOrg', 'hss', 'SetWindowOrgEx'], [12, 'SetWindowExt', 'hss', 'SetWindowExtEx'],
  [13, 'SetViewportOrg', 'hss', 'SetViewportOrgEx'], [14, 'SetViewportExt', 'hss', 'SetViewportExtEx'],
  [15, 'OffsetWindowOrg', 'hss', 'OffsetWindowOrgEx'], [16, 'ScaleWindowExt', 'hssss', 'ScaleWindowExtEx'],
  [17, 'OffsetViewportOrg', 'hss', 'OffsetViewportOrgEx'], [18, 'ScaleViewportExt', 'hssss', 'ScaleViewportExtEx'],
  [20, 'MoveTo', 'hss', 'MoveToEx'], [78, 'GetCurrentPosition', 'h', 'GetCurrentPositionEx'], [91, 'GetTextExtent', 'hpw', 'GetTextExtentPointA'],
  [94, 'GetViewportExt', 'h', 'GetViewportExtEx'], [95, 'GetViewportOrg', 'h', 'GetViewportOrgEx'],
  [96, 'GetWindowExt', 'h', 'GetWindowExtEx'], [97, 'GetWindowOrg', 'h', 'GetWindowOrgEx'],
  [148, 'SetBrushOrg', 'hss', 'SetBrushOrgEx'], [149, 'GetBrushOrg', 'h', 'GetBrushOrgEx'],
  [162, 'GetBitmapDimension', 'h', 'GetBitmapDimensionEx'], [163, 'SetBitmapDimension', 'hss', 'SetBitmapDimensionEx'],
];

export function registerSharedGdi(emu: Emulator, gdi: Win16Module, scratch: Scratch): void {
  registerShared(emu, gdi, 'GDI32.DLL', scratch, RETURNING_VALUE);
  registerShared(emu, gdi, 'GDI32.DLL', scratch, RETURNING_HANDLE, 'handle');
  registerShared(emu, gdi, 'GDI32.DLL', scratch, RETURNING_PAIR, 'pair');
}
