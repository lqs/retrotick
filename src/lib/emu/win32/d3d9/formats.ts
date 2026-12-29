import { D3DFMT as F } from './constants';

/** How the pixels of a Direct3D format are stored and given to WebGL */
export interface Format {
  /** Bytes of a pixel, or of a block of 4 × 4 pixels */
  bytes: number;
  block: 1 | 4;
  /** Name of the WebGL2 constants */
  internal: 'RGBA8' | 'RGBA8_SNORM' | 'RGBA16F' | 'RGBA32F' | 'DXT1' | 'DXT3' | 'DXT5';
  /** Convert pixels to the layout of `internal`; missing if they already have it */
  convert?: (source: Uint8Array) => Uint8Array | Uint16Array | Float32Array | Int8Array;
  /** The alpha channel is not stored */
  opaque?: boolean;
}

/** Make a converter from a function that gives a pixel as 0xAABBGGRR */
const packed = (bytes: 1 | 2 | 4, toRgba: (value: number) => number) => (source: Uint8Array): Uint8Array => {
  const count = source.length / bytes | 0, out = new Uint32Array(count);
  const words = bytes === 4 ? new Uint32Array(source.buffer, source.byteOffset, count)
    : bytes === 2 ? new Uint16Array(source.buffer, source.byteOffset, count) : source;
  for (let i = 0; i < count; i++) out[i] = toRgba(words[i]);
  return new Uint8Array(out.buffer);
};
const scale5 = (v: number): number => (v << 3) | (v >> 2), scale6 = (v: number): number => (v << 2) | (v >> 4);
const swapRedBlue = (v: number): number => (v & 0xFF00FF00) | ((v & 0xFF) << 16) | ((v >>> 16) & 0xFF);
const from555 = (v: number): number => scale5((v >> 10) & 31) | (scale5((v >> 5) & 31) << 8) | (scale5(v & 31) << 16);
const OPAQUE_ALPHA = 0xFF000000;

const floats = (channels: number, read: (view: DataView, at: number) => number, bytes: number) => (source: Uint8Array): Float32Array => {
  const view = new DataView(source.buffer, source.byteOffset), count = source.length / (channels * bytes) | 0, out = new Float32Array(count * 4).fill(1);
  for (let i = 0; i < count; i++) for (let c = 0; c < channels; c++) out[i * 4 + c] = read(view, (i * channels + c) * bytes);
  return out;
};
const halfToFloat = (h: number): number => {
  const e = (h >> 10) & 31, m = h & 1023, sign = h & 0x8000 ? -1 : 1;
  return sign * (e === 0 ? m * 2 ** -24 : e === 31 ? (m ? NaN : Infinity) : (1 + m / 1024) * 2 ** (e - 15));
};
const float32 = (v: DataView, at: number): number => v.getFloat32(at, true);
const float16 = (v: DataView, at: number): number => halfToFloat(v.getUint16(at, true));
const norm16 = (v: DataView, at: number): number => v.getUint16(at, true) / 65535;
const signed16 = (v: DataView, at: number): number => Math.max(-1, v.getInt16(at, true) / 32767);

const rgba = (bytes: 1 | 2 | 4, toRgba: (value: number) => number, opaque = false): Format =>
  ({ bytes, block: 1, internal: 'RGBA8', convert: packed(bytes, toRgba), opaque });

export const FORMATS: Record<number, Format> = {
  [F.A8R8G8B8]: rgba(4, swapRedBlue),
  [F.X8R8G8B8]: rgba(4, v => swapRedBlue(v) | OPAQUE_ALPHA, true),
  [F.A8B8G8R8]: { bytes: 4, block: 1, internal: 'RGBA8' },
  [F.X8B8G8R8]: rgba(4, v => v | OPAQUE_ALPHA, true),
  [F.R5G6B5]: rgba(2, v => scale5(v >> 11) | (scale6((v >> 5) & 63) << 8) | (scale5(v & 31) << 16) | OPAQUE_ALPHA, true),
  [F.X1R5G5B5]: rgba(2, v => from555(v) | OPAQUE_ALPHA, true),
  [F.A1R5G5B5]: rgba(2, v => from555(v) | (v & 0x8000 ? OPAQUE_ALPHA : 0)),
  [F.A4R4G4B4]: rgba(2, v => (((v >> 8) & 15) | ((v & 0xF0) << 4) | ((v & 15) << 16) | ((v >> 12) << 24)) * 17),
  [F.A8]: rgba(1, v => v << 24),
  [F.L8]: rgba(1, v => (v * 0x10101) | OPAQUE_ALPHA, true),
  [F.A8L8]: rgba(2, v => ((v & 0xFF) * 0x10101) | ((v >> 8) << 24)),
  [F.V8U8]: { bytes: 2, block: 1, internal: 'RGBA8_SNORM', convert: source => new Int8Array(packed(2, v => v | 0x7F7F0000)(source).buffer) },
  [F.Q8W8V8U8]: { bytes: 4, block: 1, internal: 'RGBA8_SNORM', convert: source => new Int8Array(source.buffer, source.byteOffset, source.length) },
  [F.V16U16]: { bytes: 4, block: 1, internal: 'RGBA32F', convert: floats(2, signed16, 2) },
  [F.G16R16]: { bytes: 4, block: 1, internal: 'RGBA32F', convert: floats(2, norm16, 2) },
  [F.A16B16G16R16]: { bytes: 8, block: 1, internal: 'RGBA16F', convert: floats(4, norm16, 2) },
  [F.R16F]: { bytes: 2, block: 1, internal: 'RGBA16F', convert: floats(1, float16, 2) },
  [F.G16R16F]: { bytes: 4, block: 1, internal: 'RGBA16F', convert: floats(2, float16, 2) },
  [F.A16B16G16R16F]: { bytes: 8, block: 1, internal: 'RGBA16F', convert: floats(4, float16, 2) },
  [F.R32F]: { bytes: 4, block: 1, internal: 'RGBA32F', convert: floats(1, float32, 4) },
  [F.G32R32F]: { bytes: 8, block: 1, internal: 'RGBA32F', convert: floats(2, float32, 4) },
  [F.A32B32G32R32F]: { bytes: 16, block: 1, internal: 'RGBA32F', convert: floats(4, float32, 4) },
  [F.DXT1]: { bytes: 8, block: 4, internal: 'DXT1' },
  [F.DXT2]: { bytes: 16, block: 4, internal: 'DXT3' },
  [F.DXT3]: { bytes: 16, block: 4, internal: 'DXT3' },
  [F.DXT4]: { bytes: 16, block: 4, internal: 'DXT5' },
  [F.DXT5]: { bytes: 16, block: 4, internal: 'DXT5' },
  [F.D16]: { bytes: 2, block: 1, internal: 'RGBA8' },
  [F.D24S8]: { bytes: 4, block: 1, internal: 'RGBA8' },
  [F.D24X8]: { bytes: 4, block: 1, internal: 'RGBA8' },
};
export const DEPTH_FORMATS: number[] = [F.D24S8, F.D24X8, F.D16];

export function pitchOf({ bytes, block }: Format, width: number): number {
  return block === 4 ? Math.max(1, (width + 3) >> 2) * bytes : (width * bytes + 3) & ~3;
}
export function rowsOf({ block }: Format, height: number): number { return block === 4 ? Math.max(1, (height + 3) >> 2) : height; }

/** Pixels without the padding at the ends of their lines */
export function withoutPadding(format: Format, width: number, rows: number, data: Uint8Array): Uint8Array {
  const pitch = pitchOf(format, width), line = format.block === 4 ? pitch : width * format.bytes;
  if (pitch === line) return data;
  const out = new Uint8Array(line * rows);
  for (let y = 0; y < rows; y++) out.set(data.subarray(y * pitch, y * pitch + line), y * line);
  return out;
}

/** Decode DXT blocks to RGBA, for volumes and for graphics chips without these formats */
export function decodeBlocks(kind: 'DXT1' | 'DXT3' | 'DXT5', width: number, height: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(width * height * 4), size = kind === 'DXT1' ? 8 : 16, view = new DataView(data.buffer, data.byteOffset, data.length);
  const palette = new Uint8Array(16), alphas = new Uint8Array(8);
  for (let by = 0, at = 0; by < height; by += 4) for (let bx = 0; bx < width; bx += 4, at += size) {
    const color = at + size - 8, c0 = view.getUint16(color, true), c1 = view.getUint16(color + 2, true), bits = view.getUint32(color + 4, true);
    [c0, c1].forEach((c, i) => palette.set([scale5(c >> 11), scale6((c >> 5) & 63), scale5(c & 31), 255], i * 4));
    const four = kind !== 'DXT1' || c0 > c1;
    for (let i = 0; i < 3; i++) {
      const a = palette[i], b = palette[4 + i];
      palette[8 + i] = four ? (2 * a + b) / 3 : (a + b) / 2;
      palette[12 + i] = four ? (a + 2 * b) / 3 : 0;
    }
    palette[11] = 255; palette[15] = four ? 255 : 0;
    if (kind === 'DXT5') {
      const [a, b] = [data[at], data[at + 1]];
      for (let i = 0; i < 8; i++) alphas[i] = i === 0 ? a : i === 1 ? b : a > b ? ((8 - i) * a + (i - 1) * b) / 7 : i < 6 ? ((6 - i) * a + (i - 1) * b) / 5 : i === 6 ? 0 : 255;
    }
    for (let i = 0; i < 16; i++) {
      const x = bx + (i & 3), y = by + (i >> 2);
      if (x >= width || y >= height) continue;
      const entry = ((bits >>> (i * 2)) & 3) * 4, to = (y * width + x) * 4;
      out.set(palette.subarray(entry, entry + 4), to);
      if (kind === 'DXT3') out[to + 3] = ((data[at + (i >> 1)] >> ((i & 1) * 4)) & 15) * 17;
      if (kind === 'DXT5') {
        const bit = i * 3, from = at + 2 + (bit >> 3);
        out[to + 3] = alphas[((data[from] | ((data[from + 1] ?? 0) << 8)) >> (bit & 7)) & 7];
      }
    }
  }
  return out;
}
