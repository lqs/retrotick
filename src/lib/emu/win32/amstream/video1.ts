import type { VideoDecoder, VideoTrack } from './avi';

const OPAQUE = 0xFF000000;
const BLOCK = 4, SKIP_FIRST = 0x84, SKIP_LAST = 0x87, FLAT = 0x80, EIGHT_COLORS_8 = 0x90, EIGHT_COLORS_16 = 0x8000;
const scale5 = (value: number): number => ((value & 31) * 255 / 31) | 0;
const color555 = (v: number): number => (OPAQUE | scale5(v >> 10) | (scale5(v >> 5) << 8) | (scale5(v) << 16)) >>> 0;

/** Microsoft Video 1: blocks of 4x4 pixels in one, two or eight colors, or left as they were */
export class Video1Decoder implements VideoDecoder {
  readonly pixels: Uint32Array;
  readonly independent = false;

  constructor(private readonly track: VideoTrack) { this.pixels = new Uint32Array(track.width * track.height).fill(OPAQUE); }

  decode(data: Uint8Array): void {
    const { width, height, bits, colors } = this.track, { pixels } = this, deep = bits === 16;
    let at = 0, skip = 0;
    const word = (): number => { const value = (data[at] ?? 0) | ((data[at + 1] ?? 0) << 8); at += 2; return value; };
    const indexed = (): number => { const i = (data[at++] ?? 0) * 4; return (OPAQUE | colors[i + 2] | (colors[i + 1] << 8) | (colors[i] << 16)) >>> 0; };
    /** `mask`: a bit for each pixel, from the lower left corner; `chosen` has two colors, or two for each quarter */
    const draw = (left: number, bottom: number, mask: number, chosen: number[]): void => {
      for (let y = 0; y < BLOCK; y++) {
        for (let x = 0; x < BLOCK; x++, mask >>= 1) {
          const quarter = chosen.length > 2 ? ((y >> 1) * 2 + (x >> 1)) * 2 : 0;
          if (left + x < width && bottom - y >= 0) pixels[(bottom - y) * width + left + x] = chosen[quarter + (mask & 1 ? 0 : 1)];
        }
      }
    };
    for (let bottom = height - 1; bottom >= 0; bottom -= BLOCK) {
      for (let left = 0; left < width; left += BLOCK) {
        if (skip) { skip--; continue; }
        if (at + 1 >= data.length) return;
        const code = word(), high = code >> 8;
        if (high >= SKIP_FIRST && high <= SKIP_LAST) { skip = ((high - SKIP_FIRST) << 8) + (code & 0xFF) - 1; continue; }
        if (high < FLAT) {
          const first = deep ? word() : 0;
          if (!deep) draw(left, bottom, code, [indexed(), indexed()]);
          else if (first & EIGHT_COLORS_16) draw(left, bottom, code, [first, ...Array.from({ length: 7 }, word)].map(color555));
          else draw(left, bottom, code, [first, word()].map(color555));
        } else if (!deep && high >= EIGHT_COLORS_8) {
          draw(left, bottom, code, Array.from({ length: 8 }, indexed));
        } else {
          const index = (code & 0xFF) * 4;
          const color = deep ? color555(code) : (OPAQUE | colors[index + 2] | (colors[index + 1] << 8) | (colors[index] << 16)) >>> 0;
          draw(left, bottom, 0, [color, color]);
        }
      }
    }
  }
}
