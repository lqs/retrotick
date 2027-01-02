/** The pictures of windows and bitmaps that OpenGL draws on, and bringing them there */
import type { Emulator } from '../../emulator';
import { drawLater, resetSurface } from '../../window-surface';
import type { DCInfo } from '../gdi32/types';
import { updateWindowDC } from '../gdi32/window-dc';
import { getClientSize } from '../user32/_helpers';
import type { WindowInfo } from '../user32/types';
import { GLSurface } from './surface';

export const PIXEL_FORMAT_DOUBLE_BUFFERED = 1;
export const PIXEL_FORMAT_SINGLE_BUFFERED = 2;

/** The pixel formats chosen, by window (or by DC when it has none) */
const pixelFormats = new WeakMap<object, number>();
/** The pictures: rendering contexts for the same window draw on the same one */
const surfaces = new WeakMap<object, GLSurface>();

/** What a DC draws on */
function drawableOf(emu: Emulator, hdc: number): WindowInfo | DCInfo | null {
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

function sizeOf(emu: Emulator, hdc: number): { width: number; height: number } {
  const dc = emu.getDC(hdc), wnd = dc?.hwnd ? emu.handles.get<WindowInfo>(dc.hwnd) : null;
  const canvas = !dc || (wnd && wnd.hwnd === emu.mainWindow) ? emu.canvas : wnd ? wnd.domCanvas : dc.canvas;
  if (canvas) return { width: Math.max(1, canvas.width), height: Math.max(1, canvas.height) };
  if (!wnd) return { width: 640, height: 480 };
  const { cw, ch } = getClientSize(wnd.style, wnd.hMenu !== 0, wnd.width, wnd.height, emu.isNE, wnd.shaped);
  return { width: cw, height: ch };
}

/** The picture of a window or bitmap, which is made or given its new size when necessary */
export function surfaceOf(emu: Emulator, hdc: number): GLSurface {
  const drawable = drawableOf(emu, hdc) ?? emu, { width, height } = sizeOf(emu, hdc), known = surfaces.get(drawable);
  if (known) {
    if (known.width !== width || known.height !== height) {
      emu.glContext?.pipeline.flush();
      known.resize(width, height);
    }
    return known;
  }
  const made = new GLSurface(width, height);
  surfaces.set(drawable, made);
  console.log(`[GL] Created a surface of ${width}x${height}`);
  return made;
}
export function disposeSurface(emu: Emulator, hdc: number, surface: GLSurface): void {
  const drawable = drawableOf(emu, hdc);
  if (drawable && surfaces.get(drawable) === surface) surfaces.delete(drawable);
  surface.dispose();
}

/**
 * Bring the picture of a window or bitmap to it. `whole`: it is finished, and has to be copied before the program
 * starts the next one. Without a back buffer it is copied once per frame, as it is then.
 */
export function presentGL(emu: Emulator, hdc: number, whole: boolean): void {
  const dc = emu.getDC(hdc), drawable = drawableOf(emu, hdc), surface = drawable && surfaces.get(drawable);
  if (!dc || !surface) return;
  const draw = (): void => {
    if (surface.isDisposed) return;
    emu.glContext?.pipeline.flush();
    surface.show();
    dc.ctx.drawImage(surface.canvas, 0, 0);
  };
  if (!dc.hwnd) {
    // Rendering to a bitmap: the program copies it to the window itself
    draw();
    emu.syncDCToCanvas(hdc);
    return;
  }
  updateWindowDC(emu, dc);
  const { ctx } = dc;
  if (whole) {
    resetSurface(ctx);
    draw();
  } else drawLater(ctx, surface, draw);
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
export function swapBuffers(emu: Emulator, hdc: number, stackBytes = SWAP_STACK_BYTES): number | undefined {
  const toWindow = !!emu.getDC(hdc)?.hwnd;
  const show = (): number => {
    presentGL(emu, hdc, true);
    if (emu.glContext && toWindow && typeof requestAnimationFrame === 'function') noteSwap(emu);
    return 1;
  };
  const frame = toWindow ? swapped.get(emu) : undefined;
  if (!frame || frame.resume) return show();
  const resume = emu.parkThen(show, stackBytes);
  if (!resume) return show();
  emu.frameYielded = true;
  frame.resume = resume;
  return undefined;
}
