import type { Emulator } from './emulator';
import type { DCInfo } from './win32/gdi32/types';
import type { WindowInfo } from './win32/user32/types';
import { getNonClientMetrics } from './win32/user32/_helpers';
import { resetSurface } from './window-surface';
import { getChildFrameDC } from './win32/gdi32/window-dc';
import { STOCK_BASE } from './win32/gdi32/_helpers';
import { resetWindowDC } from './win32/gdi32/dc-state';
import { BLACK_PEN, OPAQUE, R2_COPYPEN, WHITE_BRUSH } from './win32/types';

/** What a program has drawn on the frame of its main window; transparent everywhere else */
interface Frame {
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
  /** The DC in use, or 0 */
  hdc: number;
}

const frames = new WeakMap<Emulator, Frame>();

function metricsOf(emu: Emulator, wnd: WindowInfo) {
  return getNonClientMetrics(wnd.style, wnd.hMenu !== 0, emu.isNE, wnd.shaped);
}

function clientArea(emu: Emulator, wnd: WindowInfo): [x: number, y: number, width: number, height: number] {
  const { bw, captionH, menuH } = metricsOf(emu, wnd);
  return [bw, bw + captionH + menuH, emu.canvas!.width, emu.canvas!.height];
}

function frameOf(emu: Emulator, { width, height }: WindowInfo): Frame {
  const old = frames.get(emu);
  if (old && old.canvas.width === width && old.canvas.height === height) return old;
  const canvas = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  const frame = { canvas, ctx, hdc: 0 };
  frames.set(emu, frame);
  return frame;
}

/** DC for a whole window with its frame. Of top-level windows only the main one has a frame that can be drawn on. */
export function getFrameDC(emu: Emulator, hwnd: number): number {
  const wnd = hwnd === emu.mainWindow ? emu.handles.get<WindowInfo>(hwnd) : null;
  if (!wnd || !emu.canvas || wnd.fullscreen) return getChildFrameDC(emu, hwnd) || emu.getWindowDC(hwnd);
  const { bw, captionH, menuH } = metricsOf(emu, wnd);
  if (!bw && !captionH && !menuH) return emu.getWindowDC(hwnd);

  const open = frames.get(emu)?.hdc;
  if (open) releaseFrameDC(emu, open);
  const frame = frameOf(emu, wnd);
  const [x, y, width, height] = clientArea(emu, wnd);
  frame.ctx.clearRect(x, y, width, height);
  frame.ctx.drawImage(emu.canvas, x, y);
  const dc: DCInfo = {
    canvas: frame.canvas, ctx: frame.ctx, hwnd,
    selectedBitmap: 0,
    selectedPen: STOCK_BASE + BLACK_PEN, selectedBrush: STOCK_BASE + WHITE_BRUSH,
    selectedFont: 0, selectedPalette: 0,
    textColor: 0, bkColor: 0xFFFFFF, bkMode: OPAQUE,
    penPosX: 0, penPosY: 0, rop2: R2_COPYPEN,
  };
  frame.ctx.save();
  frame.hdc = emu.handles.alloc('dc', dc);
  return frame.hdc;
}

/** Show what was drawn with a DC from getFrameDC; false if it is some other DC */
export function releaseFrameDC(emu: Emulator, hdc: number): boolean {
  const frame = frames.get(emu);
  if (!frame || !hdc || frame.hdc !== hdc) return false;
  const dc = emu.getDC(hdc);
  if (dc) resetWindowDC(dc);
  frame.ctx.restore();
  frame.hdc = 0;
  emu.handles.free(hdc);
  const wnd = emu.handles.get<WindowInfo>(emu.mainWindow);
  if (wnd && emu.canvas && emu.canvasCtx) {
    const [x, y, width, height] = clientArea(emu, wnd);
    const ctx = emu.canvasCtx;
    resetSurface(ctx);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(frame.canvas, x, y, width, height, 0, 0, width, height);
    ctx.restore();
    frame.ctx.clearRect(x, y, width, height);
    emu.screenDirty = true;
  }
  emu.onFramePaint?.();
  return true;
}

/** The menu bar is drawn anew, over what the program had put there */
export function clearMenuBar(emu: Emulator, hwnd: number): void {
  const frame = frames.get(emu);
  const wnd = hwnd === emu.mainWindow ? emu.handles.get<WindowInfo>(hwnd) : null;
  if (!frame || !wnd) return;
  const { bw, captionH, menuH } = metricsOf(emu, wnd);
  frame.ctx.clearRect(0, bw + captionH, frame.canvas.width, menuH);
  emu.onFramePaint?.();
}

/** Copy what the program drew on the menu bar to a canvas laid over the one on the screen */
export function paintMenuBar(emu: Emulator, target: HTMLCanvasElement): void {
  const ctx = target.getContext('2d')!;
  ctx.clearRect(0, 0, target.width, target.height);
  const frame = frames.get(emu);
  const wnd = emu.handles.get<WindowInfo>(emu.mainWindow);
  if (!frame || !wnd || frame.canvas.width !== wnd.width || frame.canvas.height !== wnd.height) return;
  const { bw, captionH, menuH } = metricsOf(emu, wnd);
  if (!menuH) return;
  ctx.drawImage(frame.canvas, bw, bw + captionH, target.width, menuH, 0, Math.round((target.height - menuH) / 2), target.width, menuH);
}
