import type { Emulator } from '../../emulator';
import type { WindowInfo } from '../user32/types';
import { WM_SIZE, WS_CAPTION, WS_POPUP, WS_THICKFRAME } from '../types';
import { clientOrigin, getClientSize } from '../user32/_helpers';
import { DDSCL_EXCLUSIVE, REFRESH_RATE } from './constants';
import { boundsOf, intersect, isEmpty, toImageData, type PaletteColors, type PixelBuffer, type Rect } from './pixels';

const DESKTOP_BPP = 32;
export const FRAME_MS = 1000 / REFRESH_RATE;

interface SavedWindow { hwnd: number; x: number; y: number; width: number; height: number; style: number }

/** Display mode and visible picture of one process */
export class Display {
  width: number;
  height: number;
  bpp = DESKTOP_BPP;
  hwnd = 0;
  /** Gets the keyboard input while another window shows the picture */
  focusWindow = 0;
  private exclusive = false;
  private modeSet = false;
  private saved: SavedWindow | null = null;
  readonly desktop: { width: number; height: number; bpp: number };
  private lastFlip = 0;

  constructor(private readonly emu: Emulator) {
    this.desktop = { width: emu.screenWidth, height: emu.screenHeight, bpp: DESKTOP_BPP };
    this.width = emu.screenWidth;
    this.height = emu.screenHeight;
  }

  get fullscreen(): boolean { return this.exclusive && this.modeSet; }

  setCooperativeLevel(hwnd: number, flags: number): void {
    const exclusive = (flags & DDSCL_EXCLUSIVE) !== 0;
    if (!exclusive || hwnd !== this.hwnd) this.uncoverWindow();
    if (hwnd) this.hwnd = hwnd;
    this.exclusive = exclusive;
    this.coverScreen();
  }

  setMode(width: number, height: number, bpp: number): void {
    this.modeSet = this.emu.displayModeSet = true;
    this.applyMode(width, height, bpp);
    this.coverScreen();
  }

  restoreMode(): void {
    if (!this.modeSet) return;
    this.modeSet = this.emu.displayModeSet = false;
    this.applyMode(this.desktop.width, this.desktop.height, DESKTOP_BPP);
    this.uncoverWindow();
  }

  private applyMode(width: number, height: number, bpp: number): void {
    Object.assign(this, { width, height, bpp });
    this.emu.screenWidth = width;
    this.emu.screenHeight = height;
    this.emu.screenBpp = bpp;
  }

  /** In exclusive mode the program's window fills the screen */
  private coverScreen(): void {
    const wnd = this.fullscreen ? this.emu.handles.get<WindowInfo>(this.hwnd) : null;
    if (!wnd) return;
    const { x, y, width, height, style } = wnd;
    this.saved ??= { hwnd: this.hwnd, x, y, width, height, style };
    wnd.fullscreen = true;
    this.placeWindow(wnd, { x: 0, y: 0, width: this.width, height: this.height, style: ((style & ~(WS_CAPTION | WS_THICKFRAME)) | WS_POPUP) >>> 0 });
  }

  private uncoverWindow(): void {
    const { saved } = this;
    this.saved = null;
    const wnd = saved && this.emu.handles.get<WindowInfo>(saved.hwnd);
    if (!wnd) return;
    wnd.fullscreen = false;
    const { x, y, width, height, style } = saved;
    this.placeWindow(wnd, { x, y, width, height, style });
  }

  private placeWindow(wnd: WindowInfo, place: Omit<SavedWindow, 'hwnd'>): void {
    const { emu } = this;
    Object.assign(wnd, place);
    const { cw, ch } = getClientSize(wnd.style, wnd.hMenu !== 0, wnd.width, wnd.height);
    if (wnd.hwnd === emu.mainWindow) {
      emu.setupCanvasSize(cw, ch);
      emu.onWindowChange?.(wnd);
    }
    if (wnd.wndProc) emu.postMessage(wnd.hwnd, WM_SIZE, 0, ((ch & 0xFFFF) << 16) | (cw & 0xFFFF));
  }

  /** Show an area of the primary surface, which covers the whole screen */
  present(primary: PixelBuffer, area: Rect, palette: PaletteColors, fromGpu: (area: Rect, to: NonNullable<Emulator['canvasCtx']>, x: number, y: number) => boolean): void {
    const { emu } = this;
    const ctx = emu.canvasCtx;
    const wnd = emu.handles.get<WindowInfo>(emu.mainWindow);
    if (!ctx || !emu.canvas || !wnd) return;
    const origin = this.fullscreen ? { x: 0, y: 0 } : clientOrigin(emu, wnd);
    const visible = intersect(intersect(area, boundsOf(primary)), {
      left: origin.x, top: origin.y, right: origin.x + emu.canvas.width, bottom: origin.y + emu.canvas.height,
    });
    if (isEmpty(visible)) return;
    const x = visible.left - origin.x, y = visible.top - origin.y;
    if (!fromGpu(visible, ctx, x, y)) ctx.putImageData(toImageData(emu.memory, primary, visible, palette), x, y);
    emu.screenDirty = true;
  }

  /** Milliseconds until the picture may be exchanged again */
  flipDelay(): number { return Math.max(0, this.lastFlip + FRAME_MS - performance.now()); }

  /** Count from the frame that was due, so that a late flip does not slow down the following ones */
  noteFlip(): void {
    const now = performance.now();
    this.lastFlip = now - this.lastFlip > 2 * FRAME_MS ? now : this.lastFlip + FRAME_MS;
  }

  /** Go on after a pause in which the browser also gets to show the picture and to deliver input */
  waitThen(delay: number, then: () => number, stackBytes: number): number | undefined {
    const resume = this.emu.parkThen(then, stackBytes);
    if (!resume) return then();
    this.emu.frameYielded = true;
    setTimeout(resume, delay);
    return undefined;
  }

  scanLine(): number { return Math.floor(((performance.now() % FRAME_MS) / FRAME_MS) * (this.height + this.height / 16)); }
  inVerticalBlank(): boolean { return this.scanLine() >= this.height; }
}
