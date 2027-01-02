/**
 * Mapping modes: where GDI functions draw, and what they measure, when logical units are not pixels.
 *
 * Run: timeout 20 npx tsx tests/test-mapping-modes.mjs
 */
import { installSoftCanvas, SoftCanvas } from './soft-canvas.mjs';
import { Emulator } from '../src/lib/emu/emulator.ts';
import { registerGdi32 } from '../src/lib/emu/win32/gdi32/index.ts';
import { registerUser32 } from '../src/lib/emu/win32/user32/index.ts';

let passed = 0, failed = 0;
function eq(actual, expected, message) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) passed++;
  else { failed++; console.error(`  FAIL: ${message} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}

installSoftCanvas(800, 600);
const log = console.log;
console.log = () => {};
const emu = new Emulator();
emu.peInfo = { resources: null };
emu.cpu = { reg: new Int32Array(8) };
emu.canvas = new SoftCanvas(800, 600);
emu.canvasCtx = emu.canvas.getContext('2d');
let heap = 0x200000;
emu.allocHeap = size => { const p = heap; heap += (size + 15) & ~15; return p; };
registerUser32(emu);
registerGdi32(emu);
const { memory } = emu;
const gdi = (name, ...args) => emu.callApi(`GDI32.DLL:${name}`, ...args);
const user = (name, ...args) => emu.callApi(`USER32.DLL:${name}`, ...args);
const ints = values => { const p = emu.allocHeap(values.length * 4); values.forEach((v, i) => memory.writeU32(p + i * 4, v >>> 0)); return p; };
const read = (at, count) => Array.from({ length: count }, (_, i) => memory.readI32(at + i * 4));
const text = s => { const p = emu.allocHeap(s.length + 1); memory.writeCString(p, s); return p; };

const SIZE = 100, MM_TEXT = 1, MM_LOMETRIC = 2, MM_ANISOTROPIC = 8;
const WHITENESS = 0x00FF0062, PATCOPY = 0x00F00021, SRCCOPY = 0x00CC0020;
const WHITE_BRUSH = 0, BLACK_BRUSH = 4, NULL_BRUSH = 5, BLACK_PEN = 7, NULL_PEN = 8, SYSTEM_FONT = 13;

function picture(size = SIZE) {
  const dc = gdi('CreateCompatibleDC', 0), bitmap = gdi('CreateBitmap', size, size, 1, 32, 0);
  gdi('SelectObject', dc, bitmap);
  gdi('PatBlt', dc, 0, 0, size, size, WHITENESS);
  return dc;
}
/** A picture with this many pixels for each unit */
function scaledPicture(x, y = x, originX = 0, originY = 0) {
  const dc = picture(), UNIT = 60;
  gdi('SetMapMode', dc, MM_ANISOTROPIC);
  gdi('SetWindowExtEx', dc, UNIT, UNIT, 0);
  gdi('SetViewportExtEx', dc, x * UNIT, y * UNIT, 0);
  gdi('SetViewportOrgEx', dc, originX, originY, 0);
  return dc;
}
/** Left, top, right and bottom of what is not white, and how many such pixels there are */
function drawn(dc) {
  gdi('SaveDC', dc);
  gdi('SetMapMode', dc, MM_TEXT);
  gdi('SetWindowOrgEx', dc, 0, 0, 0);
  gdi('SetViewportOrgEx', dc, 0, 0, 0);
  const at = [];
  for (let i = 0; i < SIZE * SIZE; i++) if (gdi('GetPixel', dc, i % SIZE, Math.floor(i / SIZE)) !== 0xFFFFFF) at.push([i % SIZE, Math.floor(i / SIZE)]);
  gdi('RestoreDC', dc, -1);
  const xs = at.map(p => p[0]), ys = at.map(p => p[1]);
  return at.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs) + 1, Math.max(...ys) + 1, at.length] : null;
}
const stock = (dc, ...objects) => { for (const object of objects) gdi('SelectObject', dc, gdi('GetStockObject', object)); return dc; };
const filled = dc => stock(dc, BLACK_BRUSH, NULL_PEN), outlined = dc => stock(dc, NULL_BRUSH, BLACK_PEN);

// ---- Boxes
let dc = filled(scaledPicture(3));
gdi('Rectangle', dc, 2, 4, 12, 9);
eq(drawn(dc), [6, 12, 35, 26, 29 * 14], 'filled rectangle, three pixels a unit: without a pen one pixel less');
dc = outlined(scaledPicture(3));
gdi('Rectangle', dc, 2, 4, 12, 9);
eq(drawn(dc), [6, 12, 36, 27, 2 * 30 + 2 * 13], 'a pen of width 0 stays one pixel wide');
dc = filled(scaledPicture(0.5));
gdi('PatBlt', dc, 20, 40, 60, 80, PATCOPY);
eq(drawn(dc), [10, 20, 40, 60, 1200], 'PatBlt, half a pixel a unit');
dc = scaledPicture(2, 3, 10, 20);
gdi('SetWindowOrgEx', dc, 5, 5, 0);
user('FillRect', dc, ints([10, 10, 20, 15]), gdi('GetStockObject', BLACK_BRUSH));
eq(drawn(dc), [20, 35, 40, 50, 300], 'FillRect with origins');
user('InvertRect', dc, ints([10, 10, 20, 15]));
eq(drawn(dc), null, 'InvertRect covers the same pixels');
user('FrameRect', dc, ints([10, 10, 20, 15]), gdi('GetStockObject', BLACK_BRUSH));
eq(drawn(dc), [20, 35, 40, 50, 300 - 16 * 9], 'FrameRect is one unit wide');

// ---- An axis that grows upwards
dc = filled(scaledPicture(2, -2, 10, 90));
gdi('Rectangle', dc, 0, 30, 20, 0);
eq(drawn(dc), [10, 30, 49, 89, 39 * 59], 'upwards: Rectangle');
dc = filled(scaledPicture(2, -2, 10, 90));
gdi('PatBlt', dc, 0, 0, 20, 30, PATCOPY);
eq(drawn(dc), [10, 31, 50, 91, 2400], 'upwards: PatBlt contains the row it starts at');
dc = filled(picture());
gdi('SetMapMode', dc, MM_LOMETRIC);
const extents = ints([0, 0, 0, 0]);
gdi('GetWindowExtEx', dc, extents);
gdi('GetViewportExtEx', dc, extents + 8);
const [wx, wy, vx, vy] = read(extents, 4);
gdi('Rectangle', dc, 0, 0, 200, -100);
eq(drawn(dc)?.slice(0, 4), [0, 0, Math.round(200 * vx / wx) - 1, Math.round(-100 * vy / wy) - 1], 'MM_LOMETRIC');

// ---- Lines
dc = outlined(scaledPicture(4));
gdi('MoveToEx', dc, 2, 3, 0);
gdi('LineTo', dc, 7, 3);
eq(drawn(dc), [8, 12, 28, 13, 20], 'LineTo leaves out the last pixel');
const at = ints([0, 0]);
gdi('GetCurrentPositionEx', dc, at);
eq(read(at, 2), [7, 3], 'the current position stays in logical units');
dc = scaledPicture(0.3);
gdi('LineTo', dc, 101, 53);
gdi('GetCurrentPositionEx', dc, at);
eq(read(at, 2), [101, 53], 'the current position is not rounded');
dc = scaledPicture(4);
gdi('SelectObject', dc, gdi('CreatePen', 0, 2, 0));
gdi('MoveToEx', dc, 5, 5, 0);
gdi('LineTo', dc, 15, 5);
eq(drawn(dc).slice(0, 4), [16, 16, 64, 24], 'a pen two units wide');
dc = outlined(scaledPicture(2));
gdi('Polyline', dc, ints([1, 1, 11, 1, 11, 21]), 3);
eq(drawn(dc), [2, 2, 23, 42, 20 + 40], 'Polyline');
dc = outlined(scaledPicture(2));
gdi('PolyPolyline', dc, ints([1, 1, 11, 1, 1, 9, 11, 9]), ints([2, 2]), 2);
eq(drawn(dc), [2, 2, 22, 19, 40], 'PolyPolyline');
dc = outlined(picture());
gdi('SelectObject', dc, gdi('CreatePen', 6, 4, 0));
gdi('Rectangle', dc, 10, 10, 50, 40);
eq(drawn(dc).slice(0, 4), [10, 10, 50, 40], 'PS_INSIDEFRAME stays in the box');

// ---- Pixels
dc = scaledPicture(5, 5, 3, 3);
gdi('SetPixel', dc, 4, 6, 0x123456);
eq(drawn(dc), [23, 33, 24, 34, 1], 'SetPixel');
eq(gdi('GetPixel', dc, 4, 6), 0x123456, 'GetPixel');
eq(gdi('GetPixel', dc, -1, 0), 0xFFFFFFFF, 'GetPixel outside');

// ---- Regions: coordinates of a region to draw are logical, those of a clip region are pixels
dc = scaledPicture(2, -2, 0, 50);
gdi('FillRgn', dc, gdi('CreateRectRgn', 5, 5, 15, 20), gdi('GetStockObject', BLACK_BRUSH));
eq(drawn(dc), [10, 10, 30, 40, 600], 'FillRgn');
dc = filled(scaledPicture(2));
gdi('SelectClipRgn', dc, gdi('CreateRectRgn', 10, 10, 30, 20));
gdi('Rectangle', dc, 0, 0, 40, 40);
eq(drawn(dc), [10, 10, 30, 20, 200], 'SelectClipRgn');
dc = filled(scaledPicture(2));
gdi('IntersectClipRect', dc, 5, 5, 15, 10);
gdi('Rectangle', dc, 0, 0, 40, 40);
eq(drawn(dc), [10, 10, 30, 20, 200], 'IntersectClipRect');

// ---- Pictures
const source = filled(picture());
gdi('PatBlt', source, 0, 0, 10, 5, PATCOPY);
dc = scaledPicture(3);
gdi('BitBlt', dc, 2, 2, 10, 10, source, 0, 0, SRCCOPY);
eq(drawn(dc), [6, 6, 36, 21, 450], 'BitBlt stretches when the scales differ');
dc = scaledPicture(3);
gdi('SetMapMode', source, MM_ANISOTROPIC);
gdi('SetViewportExtEx', source, 3, 3, 0);
gdi('BitBlt', dc, 2, 2, 10, 10, source, 0, 0, SRCCOPY);
eq(drawn(dc), [6, 6, 16, 11, 50], 'BitBlt between equal scales copies');
gdi('SetMapMode', source, MM_TEXT);
dc = scaledPicture(2);
gdi('StretchBlt', dc, 1, 1, 20, 20, source, 0, 0, 10, 10, SRCCOPY);
eq(drawn(dc), [2, 2, 42, 22, 800], 'StretchBlt');
dc = scaledPicture(2, -2, 0, 80);
gdi('StretchBlt', dc, 0, 20, 10, -10, source, 0, 0, 10, 10, SRCCOPY);
eq(drawn(dc), [0, 40, 20, 50, 200], 'upwards: a negative height keeps the picture upright');
const dib = ints([40, 2, 2, 1 | (24 << 16), 0, 16, 0, 0, 0, 0]), bits = emu.allocHeap(16);
memory.copyFrom(bits, Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0])); // the lower row is black
dc = scaledPicture(4);
gdi('StretchDIBits', dc, 1, 1, 4, 4, 0, 0, 2, 2, bits, dib, 0, SRCCOPY);
eq(drawn(dc), [4, 12, 20, 20, 128], 'StretchDIBits');
dc = scaledPicture(4);
gdi('SetDIBitsToDevice', dc, 3, 3, 2, 2, 0, 0, 0, 2, bits, dib, 0);
eq(drawn(dc), [12, 13, 14, 14, 2], 'SetDIBitsToDevice never stretches');

// ---- Text: as large as a font of that many pixels, measured in logical units
const font = height => gdi('CreateFontA', height, 0, 0, 0, 400, 0, 0, 0, 0, 0, 0, 0, 0, text('Arial'));
const hello = text('Hello'), size = ints([0, 0]), metrics = emu.allocHeap(64);
const plain = picture(), large = scaledPicture(4);
gdi('SelectObject', plain, font(-40));
gdi('SelectObject', large, font(-10));
gdi('GetTextExtentPoint32A', plain, hello, 5, size);
const [width, height] = read(size, 2);
gdi('GetTextExtentPoint32A', large, hello, 5, size);
eq(read(size, 2), [Math.round(width / 4), Math.round(height / 4)], 'GetTextExtentPoint32');
gdi('GetTextMetricsA', plain, metrics);
const heights = read(metrics, 3);
gdi('GetTextMetricsA', large, metrics);
eq(read(metrics + 4, 2), heights.slice(1).map(v => Math.round(v / 4)), 'GetTextMetrics');
eq(memory.readI32(metrics), memory.readI32(metrics + 4) + memory.readI32(metrics + 8), 'the height is ascent and descent');
const box = ints([10, 10, 10, 10]);
user('DrawTextA', large, hello, 5, box, 0x400 | 0x20); // DT_CALCRECT, DT_SINGLELINE
eq(read(box, 2), [10, 10], 'DT_CALCRECT keeps the corner');
eq(read(box + 8, 1)[0] - 10, Math.ceil(width / 4), 'DT_CALCRECT width');
const up = scaledPicture(4, -4, 0, 50);
gdi('SelectObject', up, font(-10));
const upBox = ints([0, 5, 0, 5]);
eq(user('DrawTextA', up, hello, 5, upBox, 0x400 | 0x20) | 0, memory.readI32(upBox + 12) - 5, 'upwards: the height of DrawText is negative');
stock(large, SYSTEM_FONT);
stock(plain, SYSTEM_FONT);
gdi('GetTextExtentPoint32A', plain, hello, 5, size);
const stockWidth = read(size, 1)[0];
gdi('GetTextExtentPoint32A', large, hello, 5, size);
eq(read(size, 1)[0], Math.round(stockWidth / 4), 'stock fonts are not scaled');

// ---- A metafile fits the area it is played in
const meta = gdi('CreateMetaFileA', 0);
gdi('SetMapMode', meta, MM_ANISOTROPIC);
gdi('SetWindowExtEx', meta, 1000, 1000, 0);
gdi('SelectObject', meta, gdi('GetStockObject', BLACK_BRUSH));
gdi('PatBlt', meta, 100, 200, 500, 300, PATCOPY);
const file = gdi('CloseMetaFile', meta);
dc = picture();
gdi('SetMapMode', dc, MM_ANISOTROPIC);
gdi('SetViewportExtEx', dc, SIZE, SIZE, 0);
gdi('PlayMetaFile', dc, file);
eq(drawn(dc), [10, 20, 60, 50, 1500], 'PlayMetaFile');

log(`[TEST] Results: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
