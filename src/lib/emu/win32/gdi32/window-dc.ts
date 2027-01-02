import type { Emulator } from '../../emulator';
import { windowContext } from '../../window-canvas';
import { leaveSurface, placeDC, visiblePart, type Placement } from '../../window-surface';
import { SYSTEM_FONT, BLACK_PEN, OPAQUE, R2_COPYPEN, WHITE_BRUSH, WS_CHILD } from '../types';
import { clientOrigin, getClientSize } from '../user32/_helpers';
import type { WindowInfo } from '../user32/types';
import { STOCK_BASE } from './_helpers';
import { invalidate, isLocked } from '../../update-area';
import { combine, inBoth, move, shapeOf } from './region-shape';
import { resetWindowDC } from './dc-state';
import type { DCInfo } from './types';

const CS_OWNDC = 0x20, CS_CLASSDC = 0x40;

/** Canvases of windows that are not on the screen */
const hidden = new WeakMap<WindowInfo, OffscreenCanvas>();

function whole(emu: Emulator, canvas: DCInfo['canvas']): Placement {
  const ctx = windowContext(emu, canvas as HTMLCanvasElement)!;
  return { canvas, ctx, x: 0, y: 0, visible: null };
}

/** The window whose surface holds this one: itself, or an ancestor */
function surfaceRoot(emu: Emulator, wnd: WindowInfo): WindowInfo {
  let cur = wnd;
  while (cur.hwnd !== emu.mainWindow && !cur.domCanvas && cur.style & WS_CHILD) {
    const parent = cur.parent ? emu.handles.get<WindowInfo>(cur.parent) : null;
    if (!parent) break;
    cur = parent;
  }
  return cur;
}

function placementOf(emu: Emulator, hwnd: number, withFrame = false, besidePaint = false, overLock = false): Placement {
  const onMain = (): Placement => ({ canvas: emu.canvas!, ctx: emu.canvasCtx!, x: 0, y: 0, visible: null });
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd) { // the screen, of which there is what shows in the main window
    const { x, y } = clientOrigin(emu, emu.handles.get<WindowInfo>(emu.mainWindow));
    return { ...onMain(), x: -x, y: -y };
  }
  const root = surfaceRoot(emu, wnd);
  let place: Placement;
  if (root.domCanvas) place = whole(emu, root.domCanvas);
  else if (root.hwnd === emu.mainWindow && emu.canvas && emu.canvasCtx) place = onMain();
  else {
    const { cw, ch } = getClientSize(root.style, root.hMenu !== 0, root.width, root.height, emu.isNE, root.shaped);
    let canvas = hidden.get(root);
    if (!canvas || canvas.width !== cw || canvas.height !== ch) hidden.set(root, canvas = new OffscreenCanvas(cw, ch));
    place = whole(emu, canvas);
  }
  const part = visiblePart(emu, wnd, root, place.canvas, withFrame);
  if (wnd.paintArea && !withFrame && !besidePaint) part.visible = combine(shapeOf(part.visible), move(wnd.paintArea, part.x, part.y), inBoth);
  if (!overLock && isLocked(emu, wnd)) { part.visible = []; invalidate(wnd); } // it is painted when the lock ends
  return { ...place, ...part };
}

/** Follow the window of a DC: it may have moved, or be covered in another way than before */
export function updateWindowDC(emu: Emulator, dc: DCInfo): void {
  placeDC(dc, placementOf(emu, dc.hwnd, dc.withFrame, dc.besidePaint, dc.overLock));
}

/** The DC of a window; every window has one, which keeps the attributes set on it */
export function getWin32WindowDC(emu: Emulator, hwnd: number): number {
  if (hwnd && !emu.handles.get<WindowInfo>(hwnd)) return 0;
  const existing = emu.windowDCs.get(hwnd);
  if (existing && emu.getDC(existing)) return existing;
  const dc = newDC(hwnd, placementOf(emu, hwnd)), hdc = emu.handles.alloc('dc', dc);
  emu.windowDCs.set(hwnd, hdc);
  return hdc;
}

/** GetDC: while the window paints it gets another DC than BeginPaint, which is not limited to the area to paint */
export function getClientDC(emu: Emulator, hwnd: number, overLock = false): number {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (wnd && overLock && emu.lockedWindow) {
    const dc = newDC(hwnd, placementOf(emu, hwnd, false, true, true));
    dc.besidePaint = dc.overLock = true;
    return emu.handles.alloc('dc', dc);
  }
  if (!wnd?.paintArea || wnd.win16 || wnd.classInfo.style & (CS_OWNDC | CS_CLASSDC)) return getWin32WindowDC(emu, hwnd);
  const dc = newDC(hwnd, placementOf(emu, hwnd, false, true));
  dc.besidePaint = true;
  return emu.handles.alloc('dc', dc);
}

function newDC(hwnd: number, placement: Placement, withFrame = false): DCInfo {
  const dc: DCInfo = {
    canvas: placement.canvas, ctx: placement.ctx, hwnd, withFrame,
    selectedBitmap: 0, selectedPen: STOCK_BASE + BLACK_PEN, selectedBrush: STOCK_BASE + WHITE_BRUSH,
    selectedFont: STOCK_BASE + SYSTEM_FONT, selectedPalette: 0,
    textColor: 0, bkColor: 0xFFFFFF, bkMode: OPAQUE, penPosX: 0, penPosY: 0, rop2: R2_COPYPEN,
  };
  placeDC(dc, placement);
  return dc;
}

/** A DC for a child window with its edges; 0 for other windows */
export function getChildFrameDC(emu: Emulator, hwnd: number): number {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd || wnd.win16 || !(wnd.style & WS_CHILD) || wnd.mdiChild) return 0;
  return emu.handles.alloc('dc', newDC(hwnd, placementOf(emu, hwnd, true), true));
}

export function releaseChildFrameDC(emu: Emulator, hdc: number): boolean {
  const dc = emu.getDC(hdc);
  if (!dc?.withFrame && !dc?.besidePaint) return false;
  leaveSurface(dc);
  emu.handles.free(hdc);
  return true;
}

export function releaseWin32DC(emu: Emulator, hdc: number): void {
  const dc = emu.getDC(hdc);
  if (!dc || emu.windowDCs.get(dc.hwnd) !== hdc) return;
  const own = emu.handles.get<WindowInfo>(dc.hwnd)?.classInfo.style ?? 0;
  if (!(own & (CS_OWNDC | CS_CLASSDC))) resetWindowDC(dc);
  leaveSurface(dc);
}
