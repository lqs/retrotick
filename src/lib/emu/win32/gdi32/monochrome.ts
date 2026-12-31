import type { BitmapInfo, DCInfo } from './types';
import { SYSTEM_PALETTE } from '../../device-palette';
import { colorToCSS, colorToRGB, getPaletteIdx, isPaletteIndex } from './_helpers';

// Colors in bitmaps of one bit per pixel, where 1 is white

const BLACK = 0x000000, WHITE = 0xFFFFFF;

/** A color, which may be given by its number in the palette of the DC */
function plainColor({ palette }: DCInfo, color: number): number {
  if (!isPaletteIndex(color)) return color;
  const index = getPaletteIdx(color);
  if (palette) return index < palette.count ? palette.entries[index * 4] | (palette.entries[index * 4 + 1] << 8) | (palette.entries[index * 4 + 2] << 16) : BLACK;
  const system = SYSTEM_PALETTE[index] ?? BLACK;
  return (system >> 16) | (system & 0xFF00) | ((system & 0xFF) << 16);
}

/** The color that a DC really draws: on a monochrome bitmap, the background color is white and all others are black */
export function deviceColor(dc: DCInfo, color: number): number {
  const rgb = plainColor(dc, color) & WHITE;
  if (!dc.monochrome) return rgb;
  return rgb === WHITE || (rgb !== BLACK && rgb === (plainColor(dc, dc.bkColor) & WHITE)) ? WHITE : BLACK;
}

export const drawingColor = (dc: DCInfo, color: number): string => colorToCSS(deviceColor(dc, color));

/** Pixels of a source DC as a blit to another DC sees them: colors take the place of bits, or bits of colors */
export function convertedPixels(source: DCInfo, sourceBitmap: BitmapInfo | null, target: DCInfo, x: number, y: number, width: number, height: number): ImageData {
  const image = source.ctx.getImageData(x, y, width, height), px = image.data;
  const fromBits = !!sourceBitmap?.monochrome, toBits = !!target.monochrome;
  if (fromBits === toBits) return image;
  const [textR, textG, textB] = colorToRGB(plainColor(target, target.textColor)), [backR, backG, backB] = colorToRGB(fromBits ? plainColor(target, target.bkColor) : plainColor(source, source.bkColor));
  for (let i = 0; i < px.length; i += 4) {
    if (toBits) px[i] = px[i + 1] = px[i + 2] = px[i] === backR && px[i + 1] === backG && px[i + 2] === backB ? 255 : 0;
    else if (px[i] < 128) { px[i] = textR; px[i + 1] = textG; px[i + 2] = textB; }
    else { px[i] = backR; px[i + 1] = backG; px[i + 2] = backB; }
    px[i + 3] = 255;
  }
  return image;
}
