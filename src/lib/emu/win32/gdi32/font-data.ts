// The part of a TrueType font file that GetFontData can provide: the character map.
// The fonts are the browser's, so this only says which characters programs may offer.

const PLATFORM_WINDOWS = 3, ENCODING_UNICODE = 1;
const FORMAT_SEGMENTS = 4;
const CMAP_HEADER_SIZE = 12; // with one encoding record
const NO_CHARACTER = 0xFFFF;

/** Basic Latin, Latin-1 to Latin Extended-A, Greek, Cyrillic */
const RANGES = [[0x20, 0x7E], [0xA0, 0x17F], [0x391, 0x3C9], [0x400, 0x45F]];

/** Tag of the `cmap` table as passed to GetFontData */
export const CMAP_TAG = 0x70616D63;

export function buildCharacterMap(): Uint8Array {
  const segments = [...RANGES, [NO_CHARACTER, NO_CHARACTER]];
  const count = segments.length;
  const entrySelector = Math.floor(Math.log2(count));
  const searchRange = 2 << entrySelector;
  const deltas: number[] = [];
  let glyph = 1;
  for (const [start, end] of segments) {
    deltas.push((glyph - start) & 0xFFFF);
    glyph += end - start + 1;
  }
  deltas[count - 1] = 1; // maps to the missing glyph
  const subtable = [
    count * 2, searchRange, entrySelector, count * 2 - searchRange,
    ...segments.map(([, end]) => end), 0,
    ...segments.map(([start]) => start),
    ...deltas,
    ...segments.map(() => 0),
  ];
  const length = (3 + subtable.length) * 2;
  const words = [
    0, 1, PLATFORM_WINDOWS, ENCODING_UNICODE, 0, CMAP_HEADER_SIZE,
    FORMAT_SEGMENTS, length, 0, ...subtable,
  ];
  const table = new DataView(new ArrayBuffer(words.length * 2));
  words.forEach((word, i) => table.setUint16(i * 2, word));
  return new Uint8Array(table.buffer);
}
