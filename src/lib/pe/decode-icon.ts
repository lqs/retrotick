import { decodeDib } from './decode-dib';

const SIZEOF_BITMAPCOREHEADER = 12;
const PNG_SIGNATURE = 0x474E5089;

/** An icon or cursor. Pixels are RGBA; inverted ones show the opposite of what is behind them. */
export interface IconImage {
  width: number;
  height: number;
  hotspotX: number;
  hotspotY: number;
  pixels: Uint8ClampedArray;
  inverted: Uint8Array | null;
}

/** Combine a color image with a mask whose set bits leave the background: as it is under black, inverted under other colors */
export function combineMask(image: IconImage, masked: (x: number, y: number) => boolean): IconImage {
  const { width, height, pixels } = image;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (!masked(x, y)) continue;
      if (pixels[i * 4] | pixels[i * 4 + 1] | pixels[i * 4 + 2]) (image.inverted ??= new Uint8Array(width * height))[i] = 1;
      pixels.fill(0, i * 4, i * 4 + 4);
    }
  }
  return image;
}

/** Decode an icon resource: a DIB of twice the height, with the mask below the colors. Null when it is not one. */
export function decodeIcon(data: Uint8Array, hotspotX = 0, hotspotY = 0): IconImage | null {
  if (data.length < SIZEOF_BITMAPCOREHEADER) return null;
  const dib = data.slice(), header = new DataView(dib.buffer);
  const headerSize = header.getUint32(0, true);
  if (headerSize === PNG_SIGNATURE || headerSize > dib.length) return null;
  const core = headerSize === SIZEOF_BITMAPCOREHEADER;
  const height = (core ? header.getUint16(6, true) : header.getInt32(8, true)) >> 1;
  const bpp = header.getUint16(core ? 10 : 14, true);
  if (core) header.setUint16(6, height, true); else header.setInt32(8, height, true);
  const { width, imageData } = decodeDib(dib);
  const colors = (core ? 0 : header.getUint32(32, true)) || (bpp <= 8 ? 1 << bpp : 0);
  const start = headerSize + colors * (core ? 3 : 4);
  const image: IconImage = { width, height, hotspotX, hotspotY, pixels: imageData.data, inverted: null };

  if (bpp === 32) {
    const alpha = (i: number): number => dib[start + i * 4 + 3];
    let hasAlpha = false;
    for (let i = 0; i < width * height && !hasAlpha; i++) hasAlpha = alpha(i) !== 0;
    if (hasAlpha) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) image.pixels[(y * width + x) * 4 + 3] = alpha((height - 1 - y) * width + x);
      }
      return image;
    }
  }
  const stride = (bits: number): number => ((width * bits + 31) >> 5) * 4;
  const mask = start + stride(bpp) * height;
  return combineMask(image, (x, y) => (dib[mask + (height - 1 - y) * stride(1) + (x >> 3)] >> (7 - (x & 7)) & 1) !== 0);
}
