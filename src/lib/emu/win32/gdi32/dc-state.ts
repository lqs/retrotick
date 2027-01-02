import type { Emulator } from '../../emulator';
import { clipTo, isOnSurface, moveBy, restoreState, saveState } from '../../window-surface';
import type { BitmapInfo, DCInfo, SavedDC } from './types';
import type { Shape } from './region-shape';
import { MM_TEXT } from '../types';

/** Device position of logical (0,0) relative to the DC's own origin */
export function dcOffset(dc: DCInfo): { x: number; y: number } {
  return {
    x: (dc.viewportOrgX ?? 0) - (dc.windowOrgX ?? 0),
    y: (dc.viewportOrgY ?? 0) - (dc.windowOrgY ?? 0),
  };
}

/** Canvas position of a logical point; canvas pixel reads ignore the transform */
export function toCanvasPoint(dc: DCInfo, x: number, y: number): { x: number; y: number } {
  const t = dc.ctx.getTransform();
  return { x: Math.round(t.e + x * t.a), y: Math.round(t.f + y * t.d) };
}

/** Re-establish the origin after the working canvas of a memory DC was reset */
export function reapplyOffset(dc: DCInfo): void {
  const o = dcOffset(dc);
  dc.ctx.setTransform(1, 0, 0, 1, o.x, o.y);
}

/** A memory DC stops drawing on its bitmap, whose canvas must not keep the origin and the clipping of the DC */
export function leaveBitmap(emu: Emulator, dc: DCInfo): void {
  const bitmap = emu.handles.get<BitmapInfo>(dc.selectedBitmap);
  if (bitmap) bitmap.holder = undefined;
  // Every saved state may have a clipping of its own, which is another state of the canvas
  for (let i = ((dc.saved?.length ?? 0) + 1) * 2; i > 0; i--) dc.ctx.restore();
  dc.ctx.resetTransform();
}

type OrgKey = 'windowOrg' | 'viewportOrg';

export function moveOrigin(dc: DCInfo, key: OrgKey, x: number, y: number): void {
  const before = dcOffset(dc);
  dc[`${key}X`] = x;
  dc[`${key}Y`] = y;
  const after = dcOffset(dc);
  moveBy(dc, after.x - before.x, after.y - before.y);
}

/** A canvas clip can only shrink, so the state before the first change is kept to go back to */
function beginClip(dc: DCInfo): void {
  if (dc.clipSavedAt) return;
  dc.clipSavedAt = dcOffset(dc);
  saveState(dc);
}

/** Remove the clipping set since the last SaveDC (or since the DC was obtained) */
function dropClip(dc: DCInfo): void {
  const at = dc.clipSavedAt;
  dc.clip = undefined;
  if (!at) return;
  restoreState(dc);
  dc.clipSavedAt = undefined;
  if (!isOnSurface(dc)) { reapplyOffset(dc); return; }
  const now = dcOffset(dc);
  moveBy(dc, now.x - at.x, now.y - at.y);
}

/** Clip a DC to a region in device coordinates, in place of the clipping there was */
export function setClip(dc: DCInfo, shape: Shape | null): void {
  dropClip(dc);
  if (!shape) return;
  beginClip(dc);
  const { x, y } = dcOffset(dc);
  clipTo(dc, ctx => { for (const [left, top, right, bottom] of shape) ctx.rect(left - x, top - y, right - left, bottom - top); });
  dc.clip = shape;
}

/** Undo a DC's saved states down to (and including) the given level */
function restoreTo(dc: DCInfo, level: number): void {
  const stack = dc.saved ?? [];
  let state: SavedDC | undefined;
  while (stack.length >= level && stack.length > 0) {
    state = stack.pop()!;
    if (dc.clipSavedAt) restoreState(dc);
    restoreState(dc);
    dc.clipSavedAt = state.clipSavedAt;
  }
  if (!state) return;
  Object.assign(dc, state);
  if (!isOnSurface(dc)) reapplyOffset(dc);
}

/** A window DC goes back to its default origin and state stack when released */
export function resetWindowDC(dc: DCInfo): void {
  if (dc.saved?.length) restoreTo(dc, 1);
  dropClip(dc);
  moveOrigin(dc, 'windowOrg', 0, 0);
  moveOrigin(dc, 'viewportOrg', 0, 0);
  dc.mapMode = MM_TEXT;
  dc.windowExtX = dc.windowExtY = dc.viewportExtX = dc.viewportExtY = 1;
}

export function registerDCState(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  gdi32.register('SaveDC', 1, () => {
    const dc = emu.getDC(emu.readArg(0));
    if (!dc) return 0;
    const {
      selectedPen, selectedBrush, selectedFont, textColor, bkColor, bkMode, brushOrgX, brushOrgY, textCharExtra,
      penPosX, penPosY, rop2, textAlign, mapMode,
      windowOrgX, windowOrgY, viewportOrgX, viewportOrgY, stretchBltMode, polyFillMode, arcDirection, miterLimit, path,
      windowExtX, windowExtY, viewportExtX, viewportExtY, clipSavedAt, clip,
    } = dc;
    saveState(dc);
    dc.clipSavedAt = undefined;
    const stack = dc.saved ??= [];
    return stack.push({
      selectedPen, selectedBrush, selectedFont, textColor, bkColor, bkMode, brushOrgX, brushOrgY, textCharExtra,
      penPosX, penPosY, rop2, textAlign, mapMode,
      windowOrgX, windowOrgY, viewportOrgX, viewportOrgY, stretchBltMode, polyFillMode, arcDirection, miterLimit, path: path && { ...path, points: path.points.map(point => ({ ...point })) },
      windowExtX, windowExtY, viewportExtX, viewportExtY, clipSavedAt, clip,
    });
  });

  gdi32.register('RestoreDC', 2, () => {
    const dc = emu.getDC(emu.readArg(0));
    const n = emu.readArg(1) | 0;
    const depth = dc?.saved?.length ?? 0;
    // Positive: a level SaveDC returned. Negative: relative to the current state.
    const level = n < 0 ? depth + n + 1 : n;
    if (!dc || level < 1 || level > depth) return 0;
    restoreTo(dc, level);
    return 1;
  });

  const writePoint = (ptr: number, x: number, y: number) => {
    if (!ptr) return;
    emu.memory.writeU32(ptr, x >>> 0);
    emu.memory.writeU32(ptr + 4, y >>> 0);
  };

  const registerOrg = (name: 'WindowOrgEx' | 'ViewportOrgEx', key: OrgKey) => {
    const update = (relative: boolean) => () => {
      const dc = emu.getDC(emu.readArg(0));
      if (!dc) return 0;
      const oldX = dc[`${key}X`] ?? 0, oldY = dc[`${key}Y`] ?? 0;
      const x = emu.readArg(1) | 0, y = emu.readArg(2) | 0;
      writePoint(emu.readArg(3), oldX, oldY);
      moveOrigin(dc, key, relative ? oldX + x : x, relative ? oldY + y : y);
      return 1;
    };
    gdi32.register(`Set${name}`, 4, update(false));
    gdi32.register(`Offset${name}`, 4, update(true));
    gdi32.register(`Get${name}`, 2, () => {
      const dc = emu.getDC(emu.readArg(0));
      if (!dc) return 0;
      writePoint(emu.readArg(1), dc[`${key}X`] ?? 0, dc[`${key}Y`] ?? 0);
      return 1;
    });
  };
  registerOrg('WindowOrgEx', 'windowOrg');
  registerOrg('ViewportOrgEx', 'viewportOrg');

  gdi32.register('GetCurrentPositionEx', 2, () => {
    const dc = emu.getDC(emu.readArg(0));
    if (!dc) return 0;
    writePoint(emu.readArg(1), dc.penPosX, dc.penPosY);
    return 1;
  });
}
