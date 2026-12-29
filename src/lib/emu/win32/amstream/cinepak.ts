import type { VideoDecoder } from './avi';

const OPAQUE = 0xFF000000;
const FRAME_HEADER = 10, STRIP_HEADER = 12, CHUNK_HEADER = 4;
const ENTRIES = 256, PIXELS_PER_ENTRY = 4;
const KEEP_CODEBOOKS = 1; // frame flag: strips do not start with the codebooks of the strip above
// Kinds of chunks, by the high bits of their id
const CODEBOOK = 0x20, VECTORS = 0x30;
// Low bits of the ids
const SELECTIVE = 1, ONLY_V1 = 2, IS_V1_BOOK = 2, GRAY = 4;

interface Codebooks { v1: Uint32Array; v4: Uint32Array }

const clamp = (value: number): number => (value < 0 ? 0 : value > 255 ? 255 : value);
const signed = (byte: number): number => (byte << 24) >> 24;

/** Flags that are stored in groups of 32 between the data they are about */
class Reader {
  private flags = 0;
  private left = 0;
  constructor(readonly data: Uint8Array, public at: number, readonly end: number) {}
  get done(): boolean { return this.at >= this.end; }
  byte(): number { return this.at < this.end ? this.data[this.at++] : 0; }
  flag(): boolean {
    if (!this.left) {
      this.flags = (this.byte() << 24) | (this.byte() << 16) | (this.byte() << 8) | this.byte();
      this.left = 32;
    }
    const set = this.flags < 0;
    this.flags <<= 1;
    this.left--;
    return set;
  }
}

/** Cinepak: 4×4 blocks made of one or four codebook entries of 2×2 pixels */
export class CinepakDecoder implements VideoDecoder {
  readonly pixels: Uint32Array;
  readonly independent = false;
  private readonly strips: Codebooks[] = [];

  constructor(private readonly width: number, private readonly height: number) {
    this.pixels = new Uint32Array(width * height).fill(OPAQUE);
  }

  decode(data: Uint8Array): void {
    if (data.length < FRAME_HEADER) return; // a dropped frame: the picture stays
    const u16 = (at: number): number => (data[at] << 8) | data[at + 1];
    const count = u16(8);
    let at = FRAME_HEADER, top = 0;
    for (let i = 0; i < count && at + STRIP_HEADER <= data.length; i++) {
      const end = Math.min(at + Math.max(u16(at + 2), STRIP_HEADER), data.length);
      const first = u16(at + 4), last = u16(at + 8), left = u16(at + 6), right = Math.min(u16(at + 10), this.width);
      // A strip that says it starts at 0 follows the one above, and gives its height
      const from = first || top, to = first ? last : top + last;
      const books = (this.strips[i] ??= { v1: new Uint32Array(ENTRIES * PIXELS_PER_ENTRY), v4: new Uint32Array(ENTRIES * PIXELS_PER_ENTRY) });
      if (i > 0 && !(data[0] & KEEP_CODEBOOKS)) {
        books.v1.set(this.strips[i - 1].v1);
        books.v4.set(this.strips[i - 1].v4);
      }
      this.strip(data, at + STRIP_HEADER, end, books, { left, right, top: from, bottom: Math.min(to, this.height) });
      top = to;
      at = end;
    }
  }

  private strip(data: Uint8Array, start: number, end: number, books: Codebooks, area: { left: number; right: number; top: number; bottom: number }): void {
    for (let at = start; at + CHUNK_HEADER <= end;) {
      const id = data[at], size = (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3];
      const next = Math.min(at + Math.max(size, CHUNK_HEADER), end);
      const reader = new Reader(data, at + CHUNK_HEADER, next);
      if ((id & 0xF0) === CODEBOOK) this.codebook(reader, id, id & IS_V1_BOOK ? books.v1 : books.v4);
      else if ((id & 0xF0) === VECTORS) this.vectors(reader, id, books, area);
      at = next;
    }
  }

  private codebook(reader: Reader, id: number, book: Uint32Array): void {
    const luma = [0, 0, 0, 0];
    for (let entry = 0; entry < ENTRIES && !reader.done; entry++) {
      if (id & SELECTIVE && !reader.flag()) continue;
      if (reader.done) return;
      for (let i = 0; i < PIXELS_PER_ENTRY; i++) luma[i] = reader.byte();
      const u = id & GRAY ? 0 : signed(reader.byte()), v = id & GRAY ? 0 : signed(reader.byte());
      for (let i = 0; i < PIXELS_PER_ENTRY; i++) {
        const y = luma[i];
        book[entry * PIXELS_PER_ENTRY + i] = OPAQUE | clamp(y + 2 * v) | (clamp(y - (u >> 1) - v) << 8) | (clamp(y + 2 * u) << 16);
      }
    }
  }

  private vectors(reader: Reader, id: number, books: Codebooks, area: { left: number; right: number; top: number; bottom: number }): void {
    for (let y = area.top; y < area.bottom; y += 4) {
      for (let x = area.left; x < area.right; x += 4) {
        if (reader.done) return;
        if (id & SELECTIVE && !reader.flag()) continue; // the block stays as it was
        if (id & ONLY_V1 || !reader.flag()) {
          const entry = reader.byte() * PIXELS_PER_ENTRY;
          for (let i = 0; i < 4; i++) {
            const color = books.v1[entry + i];
            this.square(x + (i & 1) * 2, y + (i & 2), color, color, color, color);
          }
        } else {
          for (let i = 0; i < 4; i++) {
            const entry = reader.byte() * PIXELS_PER_ENTRY, { v4 } = books;
            this.square(x + (i & 1) * 2, y + (i & 2), v4[entry], v4[entry + 1], v4[entry + 2], v4[entry + 3]);
          }
        }
      }
    }
  }

  private square(x: number, y: number, a: number, b: number, c: number, d: number): void {
    const { pixels, width, height } = this, at = y * width + x;
    if (y >= height || x >= width) return;
    pixels[at] = a;
    if (x + 1 < width) pixels[at + 1] = b;
    if (y + 1 >= height) return;
    pixels[at + width] = c;
    if (x + 1 < width) pixels[at + width + 1] = d;
  }
}
