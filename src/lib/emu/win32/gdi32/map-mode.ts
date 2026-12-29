import type { Emulator } from '../../emulator';
import type { DCInfo } from './types';
import type { WindowInfo } from '../user32/types';
import { getClientSize } from '../user32/_helpers';
import {
  ERROR_REGION, HORZSIZE_MM, MM_ANISOTROPIC, MM_HIENGLISH, MM_HIMETRIC, MM_ISOTROPIC, MM_LOENGLISH,
  MM_LOMETRIC, MM_TEXT, MM_TWIPS, SIMPLEREGION, SIZEOF_POINT, VERTSIZE_MM,
} from '../types';

type ExtKey = 'windowExt' | 'viewportExt';

/** Logical units per millimetre of the fixed-size mapping modes */
const UNITS_PER_MM: Record<number, number> = {
  [MM_LOMETRIC]: 10,
  [MM_HIMETRIC]: 100,
  [MM_LOENGLISH]: 100 / 25.4,
  [MM_HIENGLISH]: 1000 / 25.4,
  [MM_TWIPS]: 1440 / 25.4,
  [MM_ISOTROPIC]: 10, // starts out like MM_LOMETRIC
};

function setExt(dc: DCInfo, key: ExtKey, x: number, y: number): void {
  dc[`${key}X`] = x;
  dc[`${key}Y`] = y;
}

function selectMapMode(emu: Emulator, dc: DCInfo, mode: number): void {
  dc.mapMode = mode;
  if (mode === MM_ANISOTROPIC) return; // keeps the extents it finds
  const units = UNITS_PER_MM[mode];
  if (!units) {
    setExt(dc, 'windowExt', 1, 1);
    setExt(dc, 'viewportExt', 1, 1);
    return;
  }
  setExt(dc, 'windowExt', Math.round(HORZSIZE_MM * units), Math.round(VERTSIZE_MM * units));
  setExt(dc, 'viewportExt', emu.screenWidth, -emu.screenHeight); // y grows upwards
}

/** MM_ISOTROPIC: shrink the viewport along one axis until both have the same scale */
function equalizeScale(dc: DCInfo): void {
  const vx = dc.viewportExtX ?? 1, vy = dc.viewportExtY ?? 1;
  const sx = Math.abs(vx / (dc.windowExtX ?? 1));
  const sy = Math.abs(vy / (dc.windowExtY ?? 1));
  const shrink = (ext: number, ratio: number) => Math.round(Math.abs(ext) * ratio) * Math.sign(ext) || Math.sign(ext);
  if (sx > sy) dc.viewportExtX = shrink(vx, sy / sx);
  else if (sy > sx) dc.viewportExtY = shrink(vy, sx / sy);
}

export function logicalToDevice(dc: DCInfo, x: number, y: number): { x: number; y: number } {
  return {
    x: Math.round((x - (dc.windowOrgX ?? 0)) * (dc.viewportExtX ?? 1) / (dc.windowExtX ?? 1)) + (dc.viewportOrgX ?? 0),
    y: Math.round((y - (dc.windowOrgY ?? 0)) * (dc.viewportExtY ?? 1) / (dc.windowExtY ?? 1)) + (dc.viewportOrgY ?? 0),
  };
}

export function deviceToLogical(dc: DCInfo, x: number, y: number): { x: number; y: number } {
  return {
    x: Math.round((x - (dc.viewportOrgX ?? 0)) * (dc.windowExtX ?? 1) / (dc.viewportExtX ?? 1)) + (dc.windowOrgX ?? 0),
    y: Math.round((y - (dc.viewportOrgY ?? 0)) * (dc.windowExtY ?? 1) / (dc.viewportExtY ?? 1)) + (dc.windowOrgY ?? 0),
  };
}

/** Size in pixels of the surface a DC draws on */
function surfaceSize(emu: Emulator, dc: DCInfo): { cw: number; ch: number } {
  const wnd = dc.hwnd ? emu.handles.get<WindowInfo>(dc.hwnd) : null;
  if (wnd) return getClientSize(wnd.style, wnd.hMenu !== 0, wnd.width, wnd.height, false, wnd.shaped);
  if (dc.canvas === emu.canvas) return { cw: emu.screenWidth, ch: emu.screenHeight };
  return { cw: dc.canvas.width, ch: dc.canvas.height };
}

/** Mapping modes and coordinate conversion. Drawing follows the origins, but not (yet) the scale. */
export function registerMapMode(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  const writePair = (ptr: number, x: number, y: number) => {
    if (!ptr) return;
    emu.memory.writeU32(ptr, x >>> 0);
    emu.memory.writeU32(ptr + 4, y >>> 0);
  };

  gdi32.register('SetMapMode', 2, () => {
    const dc = emu.getDC(emu.readArg(0));
    const mode = emu.readArg(1);
    if (!dc || mode < MM_TEXT || mode > MM_ANISOTROPIC) return 0;
    const old = dc.mapMode ?? MM_TEXT;
    if (mode !== old) selectMapMode(emu, dc, mode);
    return old;
  });
  gdi32.register('GetMapMode', 1, () => {
    const dc = emu.getDC(emu.readArg(0));
    return dc ? dc.mapMode ?? MM_TEXT : 0;
  });

  const registerExt = (name: 'WindowExtEx' | 'ViewportExtEx', key: ExtKey) => {
    const change = (dc: DCInfo, x: number, y: number) => {
      // The extents of the other modes are fixed; the call still succeeds
      if (dc.mapMode !== MM_ISOTROPIC && dc.mapMode !== MM_ANISOTROPIC) return 1;
      if (!x || !y) return 0;
      setExt(dc, key, x, y);
      if (dc.mapMode === MM_ISOTROPIC) equalizeScale(dc);
      return 1;
    };
    gdi32.register(`Get${name}`, 2, () => {
      const dc = emu.getDC(emu.readArg(0));
      if (!dc) return 0;
      writePair(emu.readArg(1), dc[`${key}X`] ?? 1, dc[`${key}Y`] ?? 1);
      return 1;
    });
    gdi32.register(`Set${name}`, 4, () => {
      const dc = emu.getDC(emu.readArg(0));
      if (!dc) return 0;
      writePair(emu.readArg(3), dc[`${key}X`] ?? 1, dc[`${key}Y`] ?? 1);
      return change(dc, emu.readArg(1) | 0, emu.readArg(2) | 0);
    });
    // (hdc, xMultiplier, xDivisor, yMultiplier, yDivisor, lpSize)
    gdi32.register(`Scale${name}`, 6, () => {
      const dc = emu.getDC(emu.readArg(0));
      const [xn, xd, yn, yd] = [1, 2, 3, 4].map(i => emu.readArg(i) | 0);
      if (!dc) return 0;
      const oldX = dc[`${key}X`] ?? 1, oldY = dc[`${key}Y`] ?? 1;
      writePair(emu.readArg(5), oldX, oldY);
      if (!xn || !xd || !yn || !yd) return 0;
      return change(dc, Math.trunc(oldX * xn / xd) || 1, Math.trunc(oldY * yn / yd) || 1);
    });
  };
  registerExt('WindowExtEx', 'windowExt');
  registerExt('ViewportExtEx', 'viewportExt');

  const convertPoints = (convert: typeof logicalToDevice) => () => {
    const dc = emu.getDC(emu.readArg(0));
    const points = emu.readArg(1);
    const count = emu.readArg(2) | 0;
    if (!dc) return 0;
    for (let i = 0; i < count; i++) {
      const at = points + i * SIZEOF_POINT;
      const p = convert(dc, emu.memory.readI32(at), emu.memory.readI32(at + 4));
      writePair(at, p.x, p.y);
    }
    return 1;
  };
  gdi32.register('LPtoDP', 3, convertPoints(logicalToDevice));
  gdi32.register('DPtoLP', 3, convertPoints(deviceToLogical));

  // Regions are not tracked, so this is the box of the whole surface
  gdi32.register('GetClipBox', 2, () => {
    const dc = emu.getDC(emu.readArg(0));
    const rect = emu.readArg(1);
    if (!dc || !rect) return ERROR_REGION;
    const { cw, ch } = surfaceSize(emu, dc);
    const a = deviceToLogical(dc, 0, 0), b = deviceToLogical(dc, cw, ch);
    writePair(rect, a.x, a.y);
    writePair(rect + 8, b.x, b.y);
    return SIMPLEREGION;
  });
}
