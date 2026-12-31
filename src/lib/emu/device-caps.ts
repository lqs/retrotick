import type { Emulator } from './emulator';
import { HORZSIZE_MM, VERTSIZE_MM } from './win32/types';

// GetDeviceCaps of the screen, for Win16 and Win32: the indexes are the same.

const DRIVERVERSION = 0, TECHNOLOGY = 2, HORZSIZE = 4, VERTSIZE = 6, HORZRES = 8, VERTRES = 10, BITSPIXEL = 12, PLANES = 14;
const NUMBRUSHES = 16, NUMPENS = 18, NUMCOLORS = 24, CURVECAPS = 28, LINECAPS = 30, POLYGONALCAPS = 32, TEXTCAPS = 34, CLIPCAPS = 36, RASTERCAPS = 38;
const ASPECTX = 40, ASPECTY = 42, ASPECTXY = 44, LOGPIXELSX = 88, LOGPIXELSY = 90, SIZEPALETTE = 104, NUMRESERVED = 106, COLORRES = 108;
const VREFRESH = 116, DESKTOPVERTRES = 117, DESKTOPHORZRES = 118;
const DT_RASDISPLAY = 1, CP_RECTANGLE = 1, DOTS_PER_INCH = 96;
/** Everything a raster display can do, but no palette of its own */
const ALL_CURVES = 0x1FF, ALL_LINES = 0xFE, ALL_POLYGONS = 0xFF, RASTER_TEXT = 0x7807, RASTER_OPERATIONS = 0x7E99;

export function deviceCaps(emu: Emulator, index: number, driverVersion: number, bitsPerPixel: number): number {
  const indexed = bitsPerPixel <= 8;
  switch (index) {
    case DRIVERVERSION: return driverVersion;
    case TECHNOLOGY: return DT_RASDISPLAY;
    case HORZSIZE: return HORZSIZE_MM;
    case VERTSIZE: return VERTSIZE_MM;
    case HORZRES: case DESKTOPHORZRES: return emu.screenWidth;
    case VERTRES: case DESKTOPVERTRES: return emu.screenHeight;
    case BITSPIXEL: return bitsPerPixel;
    case PLANES: return 1;
    case NUMBRUSHES: case NUMPENS: return -1;
    case NUMCOLORS: return indexed ? 1 << bitsPerPixel : -1;
    case CURVECAPS: return ALL_CURVES;
    case LINECAPS: return ALL_LINES;
    case POLYGONALCAPS: return ALL_POLYGONS;
    case TEXTCAPS: return RASTER_TEXT;
    case CLIPCAPS: return CP_RECTANGLE;
    case RASTERCAPS: return RASTER_OPERATIONS;
    case ASPECTX: case ASPECTY: return 36;
    case ASPECTXY: return 51;
    case LOGPIXELSX: case LOGPIXELSY: return DOTS_PER_INCH;
    case SIZEPALETTE: return indexed ? 1 << bitsPerPixel : 0;
    case NUMRESERVED: return indexed ? 20 : 0;
    case COLORRES: return indexed ? 18 : 24;
    case VREFRESH: return 60;
    default: return 0;
  }
}
