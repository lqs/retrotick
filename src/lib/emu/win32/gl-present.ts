/** Bringing what OpenGL has drawn to the window or bitmap */
import type { Emulator } from '../emulator';
import { drawLater, resetSurface } from '../window-surface';
import type { GL1Context } from './gl-context';
import type { DCInfo } from './gdi32/types';
import type { WindowInfo } from './user32/types';
import { WS_CHILD } from './types';

export const PIXEL_FORMAT_DOUBLE_BUFFERED = 1;
export const PIXEL_FORMAT_SINGLE_BUFFERED = 2;

/** The pixel formats chosen, by window (or by DC when it has none) */
const pixelFormats = new WeakMap<object, number>();

/** What a DC draws on: OpenGL keeps one picture for each */
export function drawableOf(emu: Emulator, hdc: number): WindowInfo | DCInfo | null {
  const dc = emu.getDC(hdc);
  if (!dc) return null;
  return (dc.hwnd && emu.handles.get<WindowInfo>(dc.hwnd)) || dc;
}

export function setPixelFormat(emu: Emulator, hdc: number, format: number): boolean {
  const drawable = drawableOf(emu, hdc);
  if (drawable) pixelFormats.set(drawable, format);
  return !!drawable;
}

export function getPixelFormat(emu: Emulator, hdc: number): number {
  const drawable = drawableOf(emu, hdc);
  return (drawable && pixelFormats.get(drawable)) ?? 0;
}

/**
 * Bring the picture of the current rendering context to the window or bitmap of a DC. `whole`: it is finished, and has
 * to be copied before the program starts the next one. Without a back buffer it is copied once per frame, as it is then.
 */
export function presentGL(emu: Emulator, hdc: number, whole: boolean, glc: GL1Context | null = emu.glContext): void {
  if (!glc || !emu.canvasCtx || !emu.canvas) return;
  const [x, bottom, width, height] = glc.getViewport();
  // The viewport counts from the bottom, a canvas from the top
  const y = glc.canvas.height - bottom - height;
  const dc = emu.getDC(hdc);
  if (dc && !dc.hwnd && dc.canvas !== emu.canvas) {
    // Rendering to a bitmap: the program copies it to the window itself
    glc.flush();
    dc.ctx.save();
    dc.ctx.resetTransform();
    dc.ctx.drawImage(glc.canvas, x, y, width, height, x, dc.canvas.height - bottom - height, width, height);
    dc.ctx.restore();
    emu.syncDCToCanvas(hdc);
    return;
  }

  const { canvasCtx } = emu;
  const target = { left: 0, top: 0, width: emu.canvas.width, height: emu.canvas.height };
  const hwnd = dc?.hwnd || emu.mainWindow;
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (wnd && hwnd !== emu.mainWindow && wnd.style & WS_CHILD) {
    target.width = wnd.width;
    target.height = wnd.height;
    for (let at: WindowInfo | null = wnd; at && at.hwnd !== emu.mainWindow; at = at.parent ? emu.handles.get<WindowInfo>(at.parent) : null) {
      target.left += at.x || 0;
      target.top += at.y || 0;
    }
  }
  const draw = (): void => {
    glc.flush();
    canvasCtx.drawImage(glc.canvas, x, y, width, height, target.left, target.top, target.width, target.height);
  };
  if (whole) {
    resetSurface(canvasCtx);
    draw();
  } else drawLater(canvasCtx, glc, draw);
}

/** Longest wait for a frame of the browser, which has none for a page that is hidden */
const FRAME_TIMEOUT_MS = 250, SWAP_STACK_BYTES = 4;
/** Programs that have brought a picture to a window since the last frame, and what goes on with the next one */
const swapped = new WeakMap<Emulator, { resume: (() => void) | null }>();

function noteSwap(emu: Emulator): void {
  const frame: { resume: (() => void) | null } = { resume: null };
  swapped.set(emu, frame);
  const end = (): void => {
    if (swapped.get(emu) !== frame) return;
    swapped.delete(emu);
    cancelAnimationFrame(request);
    clearTimeout(timer);
    frame.resume?.();
  };
  const request = requestAnimationFrame(end), timer = setTimeout(end, FRAME_TIMEOUT_MS);
}

/** SwapBuffers with a swap interval of one: every frame shows one picture, and a program that is ahead waits */
export function swapBuffers(emu: Emulator, hdc: number): number | undefined {
  const glc = emu.glContext, toWindow = !!emu.getDC(hdc)?.hwnd;
  const show = (): number => {
    presentGL(emu, hdc, true, glc);
    if (glc && toWindow && typeof requestAnimationFrame === 'function') noteSwap(emu);
    return 1;
  };
  const frame = toWindow ? swapped.get(emu) : undefined;
  if (!frame || frame.resume) return show();
  const resume = emu.parkThen(show, SWAP_STACK_BYTES);
  if (!resume) return show();
  emu.frameYielded = true;
  frame.resume = resume;
  return undefined;
}
