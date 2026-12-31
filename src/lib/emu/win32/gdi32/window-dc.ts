import type { Emulator } from '../../emulator';
import { leaveSurface, placeDC, visiblePart, type Placement } from '../../window-surface';
import { SYSTEM_FONT, BLACK_PEN, OPAQUE, R2_COPYPEN, WHITE_BRUSH, WS_CHILD } from '../types';
import { clientOrigin, getClientSize } from '../user32/_helpers';
import type { WindowInfo } from '../user32/types';
import { STOCK_BASE } from './_helpers';
import { combine, inBoth, move, shapeOf } from './region-shape';
import { resetWindowDC } from './dc-state';
import type { DCInfo } from './types';

const CS_OWNDC = 0x20, CS_CLASSDC = 0x40;

/** Canvases of windows that are not on the screen */
const hidden = new WeakMap<WindowInfo, OffscreenCanvas>();

function whole(canvas: DCInfo['canvas']): Placement {
  const ctx = canvas.getContext('2d')! as DCInfo['ctx'];
  ctx.imageSmoothingEnabled = false;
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

function placementOf(emu: Emulator, hwnd: number): Placement {
  const onMain = (): Placement => ({ canvas: emu.canvas!, ctx: emu.canvasCtx!, x: 0, y: 0, visible: null });
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd) { // the screen, of which there is what shows in the main window
    const { x, y } = clientOrigin(emu, emu.handles.get<WindowInfo>(emu.mainWindow));
    return { ...onMain(), x: -x, y: -y };
  }
  const root = surfaceRoot(emu, wnd);
  let place: Placement;
  if (root.domCanvas) place = whole(root.domCanvas);
  else if (root.hwnd === emu.mainWindow && emu.canvas && emu.canvasCtx) place = onMain();
  else {
    const { cw, ch } = getClientSize(root.style, root.hMenu !== 0, root.width, root.height, emu.isNE, root.shaped);
    let canvas = hidden.get(root);
    if (!canvas || canvas.width !== cw || canvas.height !== ch) hidden.set(root, canvas = new OffscreenCanvas(cw, ch));
    place = whole(canvas);
  }
  const part = visiblePart(emu, wnd, root, place.canvas);
  if (wnd.paintArea) part.visible = combine(shapeOf(part.visible), move(wnd.paintArea, part.x, part.y), inBoth);
  return { ...place, ...part };
}

/** Follow the window of a DC: it may have moved, or be covered in another way than before */
export function updateWindowDC(emu: Emulator, dc: DCInfo): void {
  placeDC(dc, placementOf(emu, dc.hwnd));
}

/** The DC of a window; every window has one, which keeps the attributes set on it */
export function getWin32WindowDC(emu: Emulator, hwnd: number): number {
  if (hwnd && !emu.handles.get<WindowInfo>(hwnd)) return 0;
  const existing = emu.windowDCs.get(hwnd);
  if (existing && emu.getDC(existing)) return existing;
  const placement = placementOf(emu, hwnd);
  const dc: DCInfo = {
    canvas: placement.canvas, ctx: placement.ctx, hwnd,
    selectedBitmap: 0, selectedPen: STOCK_BASE + BLACK_PEN, selectedBrush: STOCK_BASE + WHITE_BRUSH,
    selectedFont: STOCK_BASE + SYSTEM_FONT, selectedPalette: 0,
    textColor: 0, bkColor: 0xFFFFFF, bkMode: OPAQUE, penPosX: 0, penPosY: 0, rop2: R2_COPYPEN,
  };
  placeDC(dc, placement);
  const hdc = emu.handles.alloc('dc', dc);
  emu.windowDCs.set(hwnd, hdc);
  return hdc;
}

export function releaseWin32DC(emu: Emulator, hdc: number): void {
  const dc = emu.getDC(hdc);
  if (!dc || emu.windowDCs.get(dc.hwnd) !== hdc) return;
  const own = emu.handles.get<WindowInfo>(dc.hwnd)?.classInfo.style ?? 0;
  if (!(own & (CS_OWNDC | CS_CLASSDC))) resetWindowDC(dc);
  leaveSurface(dc);
}
