import type { VideoDecoder, VideoTrack } from './avi';

const OPAQUE = 0xFF000000;
// What follows a zero
const END_OF_LINE = 0, END_OF_PICTURE = 1, MOVE = 2;

/** Microsoft RLE: the run-length encoding of bitmaps, where a picture may hold only what has changed */
export class RunLengthDecoder implements VideoDecoder {
  readonly pixels: Uint32Array;
  readonly independent = false;
  private readonly colors: Uint32Array;

  constructor(private readonly track: VideoTrack) {
    const { width, height, colors, bits } = track;
    this.pixels = new Uint32Array(width * height).fill(OPAQUE);
    this.colors = Uint32Array.from({ length: 1 << bits }, (_, i) => OPAQUE | (colors[i * 4 + 2] ?? 0) | ((colors[i * 4 + 1] ?? 0) << 8) | ((colors[i * 4] ?? 0) << 16));
  }

  decode(data: Uint8Array): void {
    const { width, height, bits } = this.track, { pixels, colors } = this, small = bits === 4;
    let at = 0, x = 0, y = height - 1;
    const put = (index: number): void => {
      if (x < width && y >= 0) pixels[y * width + x] = colors[index];
      x++;
    };
    while (at + 1 < data.length) {
      const count = data[at++], value = data[at++];
      if (count) {
        for (let i = 0; i < count; i++) put(!small ? value : i & 1 ? value & 15 : value >> 4);
      } else if (value === END_OF_LINE) {
        x = 0;
        y--;
      } else if (value === END_OF_PICTURE) {
        return;
      } else if (value === MOVE) {
        x += data[at++];
        y -= data[at++];
      } else {
        const size = small ? (value + 1) >> 1 : value;
        for (let i = 0; i < value; i++) put(!small ? data[at + i] : i & 1 ? data[at + (i >> 1)] & 15 : data[at + (i >> 1)] >> 4);
        at += size + (size & 1); // filled up to a word
      }
    }
  }
}
