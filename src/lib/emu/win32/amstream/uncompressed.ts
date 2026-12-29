import type { VideoDecoder, VideoTrack } from './avi';

const OPAQUE = 0xFF000000;
const scale5 = (value: number): number => ((value & 31) * 255 / 31) | 0;

/** Pictures stored as the pixels of a DIB */
export class UncompressedDecoder implements VideoDecoder {
  readonly pixels: Uint32Array;
  readonly independent = true;
  constructor(private readonly track: VideoTrack) { this.pixels = new Uint32Array(track.width * track.height).fill(OPAQUE); }

  decode(data: Uint8Array): void {
    const { width, height, bits, topDown, colors } = this.track;
    const size = bits >> 3, pitch = (width * size + 3) & ~3;
    if (data.length < pitch * height) return; // a dropped frame: the picture stays
    for (let y = 0; y < height; y++) {
      let from = (topDown ? y : height - 1 - y) * pitch;
      for (let x = 0, to = y * width; x < width; x++, to++, from += size) {
        if (bits === 16) {
          const v = data[from] | (data[from + 1] << 8);
          this.pixels[to] = OPAQUE | scale5(v >> 10) | (scale5(v >> 5) << 8) | (scale5(v) << 16);
        } else {
          const source = bits === 8 ? colors : data, at = bits === 8 ? data[from] * 4 : from;
          this.pixels[to] = OPAQUE | source[at + 2] | (source[at + 1] << 8) | (source[at] << 16);
        }
      }
    }
  }
}
