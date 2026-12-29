import type { Emulator } from '../../emulator';
import type { DCInfo, SavedDC } from './types';
import { COMPLEXREGION, ERROR_REGION, MM_TEXT, RGN_COPY, SIMPLEREGION } from '../types';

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

/** Beyond any coordinate used for drawing */
const EVERYWHERE = 1e7;

type OrgKey = 'windowOrg' | 'viewportOrg';

function moveOrigin(dc: DCInfo, key: OrgKey, x: number, y: number): void {
  const before = dcOffset(dc);
  dc[`${key}X`] = x;
  dc[`${key}Y`] = y;
  const after = dcOffset(dc);
  dc.ctx.translate(after.x - before.x, after.y - before.y);
}

/** A canvas clip can only shrink, so the state before the first change is kept to go back to */
function beginClip(dc: DCInfo): void {
  if (dc.clipSavedAt) return;
  dc.clipSavedAt = dcOffset(dc);
  dc.ctx.save();
}

/** Remove the clipping set since the last SaveDC (or since the DC was obtained) */
function dropClip(dc: DCInfo): void {
  const at = dc.clipSavedAt;
  if (!at) return;
  dc.ctx.restore();
  dc.clipSavedAt = undefined;
  if (!dc.hwnd) { reapplyOffset(dc); return; }
  const now = dcOffset(dc);
  dc.ctx.translate(now.x - at.x, now.y - at.y);
}

/** Undo a DC's saved states down to (and including) the given level */
function restoreTo(dc: DCInfo, level: number): void {
  const stack = dc.saved ?? [];
  let state: SavedDC | undefined;
  while (stack.length >= level && stack.length > 0) {
    state = stack.pop()!;
    if (dc.clipSavedAt) dc.ctx.restore();
    dc.ctx.restore();
    dc.clipSavedAt = state.clipSavedAt;
  }
  if (!state) return;
  Object.assign(dc, state);
  if (!dc.hwnd) reapplyOffset(dc);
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
      selectedPen, selectedBrush, selectedFont, textColor, bkColor, bkMode,
      penPosX, penPosY, rop2, textAlign, mapMode,
      windowOrgX, windowOrgY, viewportOrgX, viewportOrgY, stretchBltMode, polyFillMode,
      windowExtX, windowExtY, viewportExtX, viewportExtY, clipSavedAt,
    } = dc;
    dc.ctx.save();
    dc.clipSavedAt = undefined;
    const stack = dc.saved ??= [];
    return stack.push({
      selectedPen, selectedBrush, selectedFont, textColor, bkColor, bkMode,
      penPosX, penPosY, rop2, textAlign, mapMode,
      windowOrgX, windowOrgY, viewportOrgX, viewportOrgY, stretchBltMode, polyFillMode,
      windowExtX, windowExtY, viewportExtX, viewportExtY, clipSavedAt,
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

  // IntersectClipRect / ExcludeClipRect(hdc, left, top, right, bottom)
  const clipRect = (exclude: boolean) => () => {
    const dc = emu.getDC(emu.readArg(0));
    if (!dc) return ERROR_REGION;
    const [x0, y0, x1, y1] = [1, 2, 3, 4].map(i => emu.readArg(i) | 0);
    const left = Math.min(x0, x1), top = Math.min(y0, y1);
    const width = Math.abs(x1 - x0), height = Math.abs(y1 - y0);
    if (exclude && (!width || !height)) return SIMPLEREGION;
    beginClip(dc);
    dc.ctx.beginPath();
    if (exclude) dc.ctx.rect(-EVERYWHERE, -EVERYWHERE, 2 * EVERYWHERE, 2 * EVERYWHERE);
    dc.ctx.rect(left, top, width, height);
    dc.ctx.clip(exclude ? 'evenodd' : 'nonzero');
    return exclude ? COMPLEXREGION : SIMPLEREGION;
  };
  gdi32.register('IntersectClipRect', 5, clipRect(false));
  gdi32.register('ExcludeClipRect', 5, clipRect(true));

  // Regions have no shape here: selecting one only removes the clipping there was
  const selectClip = () => {
    const dc = emu.getDC(emu.readArg(0));
    if (!dc) return ERROR_REGION;
    dropClip(dc);
    return SIMPLEREGION;
  };
  gdi32.register('SelectClipRgn', 2, selectClip);
  gdi32.register('ExtSelectClipRgn', 3, () =>
    emu.readArg(1) && emu.readArg(2) !== RGN_COPY ? SIMPLEREGION : selectClip());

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
