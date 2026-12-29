import type { Emulator } from '../emulator';
import type { DCInfo, BitmapInfo, BrushInfo } from '../win32/gdi32/types';

// Color and brush helpers shared by the Win16 GDI and USER modules

export function colorToCSS(bgr: number): string {
  const r = bgr & 0xFF;
  const g = (bgr >> 8) & 0xFF;
  const b = (bgr >> 16) & 0xFF;
  return `rgb(${r},${g},${b})`;
}

/**
 * Check if a DC targets a monochrome bitmap.
 * When drawing to a monochrome DC, colors must be thresholded:
 * color matching bkColor → white (1), otherwise → black (0).
 */
export function isDCMonochrome(emu: Emulator, dc: DCInfo): boolean {
  if (!dc.selectedBitmap) return false;
  const bmp = emu.handles.get<BitmapInfo>(dc.selectedBitmap);
  return !!bmp?.monochrome;
}

/**
 * Convert a CSS color string to monochrome for a destination DC.
 * In real Windows, when drawing on a monochrome DC:
 *   color == DC bkColor → white pixel (preserved/transparent in masks)
 *   color != DC bkColor → black pixel (opaque in masks)
 */
export function monoThreshold(dc: DCInfo, cssColor: string): string {
  // Parse the CSS color to BGR
  const m = cssColor.match(/rgb\((\d+),(\d+),(\d+)\)/);
  if (!m) return cssColor;
  const r = parseInt(m[1]), g = parseInt(m[2]), b = parseInt(m[3]);
  const bgr = r | (g << 8) | (b << 16);
  // Compare with bkColor: match → white, else → black
  return bgr === dc.bkColor ? '#fff' : '#000';
}

export function brushToFillStyle(dc: DCInfo, brush: BrushInfo): string | CanvasPattern | null {
  if (brush.patternBitmap) {
    // Check if the pattern bitmap is monochrome — if so, colorize it using
    // the DC's textColor (for black pixels) and bkColor (for white pixels).
    // This is how Windows renders mono pattern brushes on color DCs.
    const patCanvas = brush.patternBitmap;
    const pw = patCanvas.width, ph = patCanvas.height;
    if (pw > 0 && ph > 0) {
      const patCtx = patCanvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
      const patData = patCtx.getImageData(0, 0, pw, ph);
      // Detect if pattern is monochrome (only black and white pixels)
      let isMono = true;
      for (let i = 0; i < patData.data.length; i += 4) {
        const r = patData.data[i], g = patData.data[i+1], b = patData.data[i+2];
        if (!((r === 0 && g === 0 && b === 0) || (r === 255 && g === 255 && b === 255))) {
          isMono = false; break;
        }
      }
      if (isMono) {
        // Create a colorized copy of the pattern
        const colorCanvas = new OffscreenCanvas(pw, ph);
        const colorCtx = colorCanvas.getContext('2d')!;
        const colorData = colorCtx.createImageData(pw, ph);
        const txR = dc.textColor & 0xFF, txG = (dc.textColor >> 8) & 0xFF, txB = (dc.textColor >> 16) & 0xFF;
        const bkR = dc.bkColor & 0xFF, bkG = (dc.bkColor >> 8) & 0xFF, bkB = (dc.bkColor >> 16) & 0xFF;
        for (let i = 0; i < patData.data.length; i += 4) {
          const isBlack = patData.data[i] === 0;
          colorData.data[i] = isBlack ? txR : bkR;
          colorData.data[i+1] = isBlack ? txG : bkG;
          colorData.data[i+2] = isBlack ? txB : bkB;
          colorData.data[i+3] = 255;
        }
        colorCtx.putImageData(colorData, 0, 0);
        return dc.ctx.createPattern(colorCanvas, 'repeat');
      }
    }
    return dc.ctx.createPattern(patCanvas, 'repeat');
  }
  return colorToCSS(brush.color);
}

/** Fill a rectangle with a brush handle, ignoring the DC's selected brush and ROP2 mode */
export function fillRectWithBrush(emu: Emulator, dc: DCInfo, hBrush: number, x: number, y: number, w: number, h: number): void {
  const brush = emu.getBrush(hBrush);
  if (!brush || brush.isNull) return;
  let fill = brushToFillStyle(dc, brush) || colorToCSS(brush.color);
  if (typeof fill === 'string' && isDCMonochrome(emu, dc)) fill = monoThreshold(dc, fill);
  dc.ctx.fillStyle = fill;
  dc.ctx.fillRect(x, y, w, h);
}
