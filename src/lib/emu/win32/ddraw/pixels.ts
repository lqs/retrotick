import type { Emulator } from '../../emulator';

type Memory = Emulator['memory'];
export interface Rect { left: number; top: number; right: number; bottom: number }
export interface PixelFormat { bpp: number; r: number; g: number; b: number; a: number; depth?: boolean; stencil?: number }
/** 256 RGBA pixels in canvas byte order */
export type PaletteColors = Uint32Array;
/** The part of a surface that holds its pixels */
export interface PixelBuffer { width: number; height: number; pitch: number; pixels: number; format: PixelFormat }

const OPAQUE = 0xFF000000;

export function defaultFormat(bpp: number): PixelFormat {
  if (bpp === 16) return { bpp, r: 0xF800, g: 0x07E0, b: 0x001F, a: 0 };
  if (bpp === 24 || bpp === 32) return { bpp, r: 0xFF0000, g: 0x00FF00, b: 0x0000FF, a: 0 };
  return { bpp, r: 0, g: 0, b: 0, a: 0 };
}

/** Depth in the low bits and the stencil in the highest ones */
export const depthFormat = (bpp: number, stencil = 0): PixelFormat => ({ bpp, r: 0, g: 0, b: 0, a: 0, depth: true, stencil });

export const bytesPerPixel = (format: PixelFormat): number => format.bpp >> 3;
export const isEmpty = (r: Rect): boolean => r.right <= r.left || r.bottom <= r.top;
export const boundsOf = (s: PixelBuffer): Rect => ({ left: 0, top: 0, right: s.width, bottom: s.height });
export const intersect = (a: Rect, b: Rect): Rect => ({
  left: Math.max(a.left, b.left), top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom),
});
export const contains = (outer: Rect, r: Rect): boolean =>
  r.left >= outer.left && r.top >= outer.top && r.right <= outer.right && r.bottom <= outer.bottom;

export function readRect(memory: Memory, address: number): Rect {
  return {
    left: memory.readI32(address), top: memory.readI32(address + 4),
    right: memory.readI32(address + 8), bottom: memory.readI32(address + 12),
  };
}

const addressOf = (s: PixelBuffer, x: number, y: number): number => s.pixels + y * s.pitch + x * bytesPerPixel(s.format);

/** Pixel values of `width` pixels in a row */
function readRow(memory: Memory, s: PixelBuffer, x: number, y: number, width: number): Uint8Array | Uint16Array | Uint32Array {
  const size = bytesPerPixel(s.format);
  const raw = memory.slice(addressOf(s, x, y), width * size);
  if (size === 1) return raw;
  if (size === 2) return new Uint16Array(raw.buffer, raw.byteOffset, width);
  if (size === 4) return new Uint32Array(raw.buffer, raw.byteOffset, width);
  const row = new Uint32Array(width);
  for (let i = 0; i < width; i++) row[i] = raw[i * 3] | (raw[i * 3 + 1] << 8) | (raw[i * 3 + 2] << 16);
  return row;
}

function writeRow(memory: Memory, s: PixelBuffer, x: number, y: number, row: Uint8Array | Uint16Array | Uint32Array): void {
  const size = bytesPerPixel(s.format);
  let raw: Uint8Array;
  if (size === 3) {
    raw = new Uint8Array(row.length * 3);
    for (let i = 0; i < row.length; i++) { raw[i * 3] = row[i]; raw[i * 3 + 1] = row[i] >> 8; raw[i * 3 + 2] = row[i] >> 16; }
  } else {
    raw = new Uint8Array(row.buffer, row.byteOffset, row.byteLength);
  }
  memory.copyFrom(addressOf(s, x, y), raw);
}

const shiftOf = (mask: number): number => (mask ? 31 - Math.clz32(mask & -mask) : 0);

/** Functions between pixel values and RGBA in canvas byte order */
function channel(mask: number): { get: (v: number) => number; put: (c: number) => number } {
  const shift = shiftOf(mask), max = mask >>> shift;
  if (!max) return { get: () => 0, put: () => 0 };
  if (max === 0xFF) return { get: v => (v >>> shift) & 0xFF, put: c => c << shift };
  const table = Uint8Array.from({ length: Math.min(max, 0xFFFF) + 1 }, (_, i) => Math.round((i * 255) / max));
  return { get: v => table[(v & mask) >>> shift], put: c => Math.round((c * max) / 255) << shift };
}

export function decoder(format: PixelFormat, palette: PaletteColors): (value: number) => number {
  if (format.bpp === 8) return v => palette[v];
  const r = channel(format.r), g = channel(format.g), b = channel(format.b);
  return v => (OPAQUE | r.get(v) | (g.get(v) << 8) | (b.get(v) << 16)) >>> 0;
}

function nearestIndex(palette: PaletteColors, color: number): number {
  let best = 0, bestDistance = Infinity;
  for (let i = 0; i < palette.length && bestDistance > 0; i++) {
    const p = palette[i];
    const dr = (p & 0xFF) - (color & 0xFF), dg = ((p >> 8) & 0xFF) - ((color >> 8) & 0xFF), db = ((p >> 16) & 0xFF) - ((color >> 16) & 0xFF);
    const distance = dr * dr + dg * dg + db * db;
    if (distance < bestDistance) { best = i; bestDistance = distance; }
  }
  return best;
}

function encoder(format: PixelFormat, palette: PaletteColors): (color: number) => number {
  if (format.bpp === 8) {
    const known = new Map<number, number>();
    return color => {
      let index = known.get(color);
      if (index === undefined) known.set(color, index = nearestIndex(palette, color));
      return index;
    };
  }
  const r = channel(format.r), g = channel(format.g), b = channel(format.b);
  return c => (r.put(c & 0xFF) | g.put((c >> 8) & 0xFF) | b.put((c >> 16) & 0xFF) | format.a) >>> 0;
}

/** Decode an area for display */
export function toImageData(memory: Memory, s: PixelBuffer, area: Rect, palette: PaletteColors): ImageData {
  const width = area.right - area.left, height = area.bottom - area.top;
  const image = new ImageData(width, height);
  const out = new Uint32Array(image.data.buffer);
  const decode = decoder(s.format, palette);
  for (let y = 0; y < height; y++) {
    const row = readRow(memory, s, area.left, area.top + y, width);
    const at = y * width;
    if (s.format.bpp === 8) for (let x = 0; x < width; x++) out[at + x] = palette[row[x]];
    else for (let x = 0; x < width; x++) out[at + x] = decode(row[x]);
  }
  return image;
}

/** Store the pixels of `after` that differ from `before`, so that the others keep their exact value */
export function storeChanges(memory: Memory, s: PixelBuffer, before: ImageData, after: ImageData, palette: PaletteColors): void {
  const old = new Uint32Array(before.data.buffer), now = new Uint32Array(after.data.buffer);
  const encode = encoder(s.format, palette);
  for (let y = 0; y < s.height; y++) {
    const at = y * s.width;
    let row: ReturnType<typeof readRow> | null = null;
    for (let x = 0; x < s.width; x++) {
      if (old[at + x] === now[at + x]) continue;
      row ??= readRow(memory, s, 0, y, s.width);
      row[x] = encode(now[at + x]);
    }
    if (row) writeRow(memory, s, 0, y, row);
  }
}

/** Draw a picture of RGBA pixels, stretched to `area` */
export function drawImage(memory: Memory, s: PixelBuffer, area: Rect, image: { pixels: Uint32Array; width: number; height: number }, palette: PaletteColors): void {
  const to = intersect(area, boundsOf(s));
  if (isEmpty(to)) return;
  const encode = encoder(s.format, palette);
  const scaleX = image.width / (area.right - area.left), scaleY = image.height / (area.bottom - area.top);
  const columns = Uint32Array.from({ length: to.right - to.left }, (_, x) => Math.floor((to.left - area.left + x) * scaleX));
  for (let y = to.top; y < to.bottom; y++) {
    const row = readRow(memory, s, to.left, y, columns.length), from = Math.floor((y - area.top) * scaleY) * image.width;
    for (let x = 0; x < columns.length; x++) row[x] = encode(image.pixels[from + columns[x]]);
    writeRow(memory, s, to.left, y, row);
  }
}

export function fillRect(memory: Memory, s: PixelBuffer, area: Rect, value: number): void {
  const size = bytesPerPixel(s.format), width = area.right - area.left;
  const row = size === 1 ? new Uint8Array(width) : size === 2 ? new Uint16Array(width) : new Uint32Array(width);
  row.fill(value);
  for (let y = area.top; y < area.bottom; y++) writeRow(memory, s, area.left, y, row);
}

export interface BlitOptions {
  sourceKey?: number; // source pixels of this value are skipped
  destKey?: number;   // only destination pixels of this value are replaced
  mirrorX?: boolean;
  mirrorY?: boolean;
  sourcePalette: PaletteColors;
  destPalette: PaletteColors;
}

const sameFormat = (a: PixelFormat, b: PixelFormat): boolean => a.bpp === b.bpp && a.r === b.r && a.g === b.g && a.b === b.b;

/** Copy `from` to `to`, stretching as needed; only pixels inside of `clip` change */
export function blit(memory: Memory, dst: PixelBuffer, to: Rect, src: PixelBuffer, from: Rect, clip: Rect, options: BlitOptions): void {
  const area = intersect(to, clip);
  if (isEmpty(area) || isEmpty(from)) return;
  const toW = to.right - to.left, toH = to.bottom - to.top, fromW = from.right - from.left, fromH = from.bottom - from.top;
  const { sourceKey, destKey, mirrorX, mirrorY } = options;
  const width = area.right - area.left, height = area.bottom - area.top;
  const convert = !sameFormat(src.format, dst.format);
  const plain = toW === fromW && !mirrorX && !convert && sourceKey === undefined && destKey === undefined;

  const columns = new Int32Array(width);
  for (let x = 0; x < width; x++) {
    const at = Math.floor(((area.left - to.left + x) * fromW) / toW);
    columns[x] = mirrorX ? fromW - 1 - at : at;
  }
  const decode = convert ? decoder(src.format, options.sourcePalette) : null;
  const encode = convert ? encoder(dst.format, options.destPalette) : null;

  // Within one surface the rows go in the direction that reads each before it is overwritten
  const upwards = src.pixels === dst.pixels && to.top > from.top;
  for (let i = 0; i < height; i++) {
    const y = upwards ? height - 1 - i : i;
    let line = Math.floor(((area.top - to.top + y) * fromH) / toH);
    if (mirrorY) line = fromH - 1 - line;
    if (plain) {
      memory.copyBlock(addressOf(dst, area.left, area.top + y), addressOf(src, from.left + columns[0], from.top + line), width * bytesPerPixel(dst.format));
      continue;
    }
    const source = readRow(memory, src, from.left, from.top + line, fromW);
    const target = readRow(memory, dst, area.left, area.top + y, width);
    for (let x = 0; x < width; x++) {
      const value = source[columns[x]];
      if (value === sourceKey || (destKey !== undefined && target[x] !== destKey)) continue;
      target[x] = decode && encode ? encode(decode(value)) : value;
    }
    writeRow(memory, dst, area.left, area.top + y, target);
  }
}
