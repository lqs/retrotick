// Decoders of films: Microsoft RLE and Microsoft Video 1
import assert from 'node:assert/strict';
import { RunLengthDecoder } from '../src/lib/emu/win32/amstream/run-length.ts';
import { Video1Decoder } from '../src/lib/emu/win32/amstream/video1.ts';

const colors = new Uint8Array(1024);
colors.set([0, 0, 0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0]); // black, red, green, blue as BGR0
const NAMES = new Map([[0xFF000000, '.'], [0xFF0000FF, 'r'], [0xFF00FF00, 'g'], [0xFFFF0000, 'b']]);
const rows = ({ pixels }, width) => [...pixels].map(p => NAMES.get(p >>> 0) ?? '?').join('').match(new RegExp(`.{${width}}`, 'g')).join(' ');

const rle8 = new RunLengthDecoder({ width: 4, height: 2, bits: 8, colors });
rle8.decode(Uint8Array.of(3, 1, 0, 0, 0, 3, 2, 3, 2, 0, 0, 1)); // a run, a new line, literal pixels with a filling byte, the end
assert.equal(rows(rle8, 4), 'gbg. rrr.');
rle8.decode(Uint8Array.of(0, 2, 3, 1, 1, 3, 0, 1)); // only one pixel changes
assert.equal(rows(rle8, 4), 'gbgb rrr.');
const rle4 = new RunLengthDecoder({ width: 4, height: 1, bits: 4, colors });
rle4.decode(Uint8Array.of(3, 0x12, 0, 1));
assert.equal(rows(rle4, 4), 'rgr.');

const video = new Video1Decoder({ width: 8, height: 4, bits: 8, colors });
video.decode(Uint8Array.of(0x01, 0x80, 0x0F, 0x00, 2, 3)); // a red block, and one with a green lowest line in blue
assert.equal(rows(video, 8), 'rrrrbbbb rrrrbbbb rrrrbbbb rrrrgggg');
video.decode(Uint8Array.of(0x01, 0x84, 0x02, 0x80)); // the first block stays
assert.equal(rows(video, 8), 'rrrrgggg rrrrgggg rrrrgggg rrrrgggg');
console.log('OK');
