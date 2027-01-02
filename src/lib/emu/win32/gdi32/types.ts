import type { PathInfo } from './figures';
import type { Shape } from './region-shape';
export interface DCInfo {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  hwnd: number;
  /** Of a whole child window, not only of its client area */
  withFrame?: boolean;
  /** Obtained with GetDC while BeginPaint had one for the same window */
  besidePaint?: boolean;
  /** It draws on a window that LockWindowUpdate holds */
  overLock?: boolean;
  selectedBitmap: number;
  /** The selected bitmap has one bit per pixel */
  monochrome?: boolean;
  selectedPen: number;
  selectedBrush: number;
  selectedFont: number;
  selectedPalette: number;
  /** What selectedPalette stands for; none: the default palette */
  palette?: PaletteInfo | null;
  textColor: number;
  bkColor: number;
  bkMode: number;
  penPosX: number;
  penPosY: number;
  rop2: number;
  /** Draw text without smoothing: the edges would mix with the color key of the surface */
  sharpText?: boolean;
  textAlign?: number;
  textCharExtra?: number;
  textJustBreakCount?: number;
  textJustBreakExtra?: number;
  mapMode?: number;
  /** A drawing function runs whose coordinates are already in pixels, see scaling.ts */
  inPixels?: boolean;
  windowOrgX?: number;
  windowOrgY?: number;
  windowExtX?: number;
  windowExtY?: number;
  viewportOrgX?: number;
  viewportOrgY?: number;
  viewportExtX?: number;
  viewportExtY?: number;
  polyFillMode?: number;
  arcDirection?: number;
  miterLimit?: number;
  path?: PathInfo;
  stretchBltMode?: number;
  brushOrgX?: number;
  brushOrgY?: number;
  /** Palette index buffer for palette animation: stores palette index per pixel (0 = no palette) */
  palIndexBuf?: Uint8Array;
  /** Number of unmatched SaveDC calls on this DC (like Wine's save_level).
   *  Used by releaseChildDC to pop all remaining saves when the DC is released. */
  saveLevel?: number;
  /** Origin of the DC when the canvas state under its clipping was saved; unset without clipping */
  clipSavedAt?: { x: number; y: number };
  /** Clip region in device coordinates; unset without clipping */
  clip?: Shape;
  /** States pushed by Win32 SaveDC, oldest first */
  saved?: SavedDC[];
}

/** The attributes SaveDC keeps and RestoreDC brings back */
export type SavedDC = Pick<DCInfo,
  'brushOrgX' | 'brushOrgY' | 'textCharExtra' | 'selectedPen' | 'selectedBrush' | 'selectedFont' | 'textColor' | 'bkColor' | 'bkMode'
  | 'penPosX' | 'penPosY' | 'rop2' | 'textAlign' | 'mapMode' | 'windowOrgX' | 'windowOrgY'
  | 'viewportOrgX' | 'viewportOrgY' | 'stretchBltMode' | 'polyFillMode' | 'arcDirection' | 'miterLimit' | 'path'
  | 'windowExtX' | 'windowExtY' | 'viewportExtX' | 'viewportExtY' | 'clipSavedAt' | 'clip'>;

export interface RegionInfo { shape: Shape }

export interface BitmapInfo {
  width: number;
  height: number;
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
  imageData?: ImageData;
  monochrome?: boolean;
  /** The DC that it is selected into */
  holder?: number;
  dibBitsPtr?: number;  // emulator memory address of DIB section pixel data
  dibBpp?: number;      // bits per pixel of DIB section
  dibMasks?: [number, number, number]; // red, green and blue of a 16-bit pixel; 5 bits each by default
  dibTopDown?: boolean; // DIB created with negative height (top-down row order)
  dibColorTable?: number[]; // palette colors (0x00BBGGRR) for <=8bpp DIB sections
  dimX?: number;        // logical dimension set by SetBitmapDimension
  dimY?: number;        // logical dimension set by SetBitmapDimension
}

export interface PenInfo {
  style: number;
  /** In logical units; 0: one pixel, whatever the scale */
  width: number;
  color: number;
  /** One pixel wide, whatever the scale */
  cosmetic?: boolean;
  /** Lengths of the lines and gaps of a pen of the style PS_USERSTYLE */
  dashes?: number[];
}

export interface BrushInfo {
  color: number;
  style?: number;
  /** Kind of the lines of a hatched brush */
  hatch?: number;
  isNull: boolean;
  patternBitmap?: OffscreenCanvas | HTMLCanvasElement;
  /** The pattern has one bit per pixel, drawn in the colors of the DC */
  monochrome?: boolean;
}

export interface PaletteInfo {
  entries: Uint8Array; // R,G,B,flags per entry (4 bytes each)
  count: number;
}
