/**
 * Enhanced metafiles: what is recorded and played must look like the same calls made directly.
 *
 * Run: timeout 30 npx tsx tests/test-enhanced-metafile.mjs
 */
import { installSoftCanvas, SoftCanvas } from './soft-canvas.mjs';
import { Emulator } from '../src/lib/emu/emulator.ts';
import { registerGdi32 } from '../src/lib/emu/win32/gdi32/index.ts';
import { registerUser32 } from '../src/lib/emu/win32/user32/index.ts';

let passed = 0, failed = 0;
const check = (ok, message) => { if (ok) passed++; else { failed++; console.error(`  FAIL: ${message}`); } };
const same = (actual, expected, message) => check(JSON.stringify(actual) === JSON.stringify(expected), `${message}: ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`);

installSoftCanvas(800, 600);
const log = console.log;
console.log = () => {};
const emu = new Emulator();
emu.peInfo = { resources: null };
emu.cpu = { reg: new Int32Array(8) };
emu.canvas = new SoftCanvas(800, 600);
emu.canvasCtx = emu.canvas.getContext('2d');
emu.screenWidth = 800;
emu.screenHeight = 600;
let heap = 0x200000;
emu.allocHeap = size => { const p = heap; heap += (size + 15) & ~15; return p; };
registerUser32(emu);
registerGdi32(emu);
const { memory } = emu;
const gdi = (name, ...args) => emu.callApi(`GDI32.DLL:${name}`, ...args), user = (name, ...args) => emu.callApi(`USER32.DLL:${name}`, ...args);
const ints = values => { const p = emu.allocHeap(values.length * 4); values.forEach((v, i) => memory.writeU32(p + i * 4, v >>> 0)); return p; };
const text = s => { const p = emu.allocHeap(s.length + 2); memory.copyFrom(p, Uint8Array.from(s + '\0', c => c.charCodeAt(0))); return p; };

const SIZE = 64;
function picture() {
  const dc = gdi('CreateCompatibleDC', 0), bitmap = gdi('CreateBitmap', SIZE, SIZE, 1, 32, 0);
  gdi('SelectObject', dc, bitmap);
  gdi('PatBlt', dc, 0, 0, SIZE, SIZE, 0x00FF0062);
  return dc;
}
const plain = dc => { gdi('SetMapMode', dc, 1); gdi('SetWindowOrgEx', dc, 0, 0, 0); return dc; };
const pixels = dc => Array.from({ length: SIZE * SIZE }, (_, i) => gdi('GetPixel', dc, i % SIZE, Math.floor(i / SIZE)));
// 800 by 600 pixels are 320 by 240 millimetres: a pixel is 40 hundredths
const FRAME = ints([0, 0, SIZE * 40, SIZE * 40]), WHOLE = ints([0, 0, SIZE, SIZE]), white = pixels(picture());
const source = picture();
gdi('SetPixel', source, 1, 2, 0x112233);
gdi('SetPixel', source, 5, 6, 0x0000FF);
const dib = ints([40, 2, 2, 1 | (24 << 16), 0, 16, 0, 0, 0, 0]), bits = emu.allocHeap(16);
memory.copyFrom(bits, Uint8Array.from([1, 2, 3, 40, 50, 60, 0, 0, 70, 80, 90, 255, 0, 0, 0, 0]));
const stripeBits = emu.allocHeap(16);
memory.copyFrom(stripeBits, Uint8Array.from({ length: 16 }, (_, i) => i & 1 ? 0 : 0xF0));
const stripes = gdi('CreateBitmap', 8, 8, 1, 1, stripeBits);
const withBrush = (dc, color, draw) => { const brush = gdi('CreateSolidBrush', color), old = gdi('SelectObject', dc, brush); draw(); gdi('SelectObject', dc, old); gdi('DeleteObject', brush); };

const scenes = {
  'rectangles': dc => { withBrush(dc, 0x3366CC, () => gdi('Rectangle', dc, 4, 5, 30, 40)); gdi('Rectangle', dc, 35, 5, 60, 20); },
  'round figures': dc => withBrush(dc, 0x00AA55, () => { gdi('BeginPath', dc); gdi('Ellipse', dc, 2, 2, 30, 30); gdi('RoundRect', dc, 32, 2, 60, 30, 8, 8); gdi('Pie', dc, 2, 32, 30, 60, 30, 46, 2, 32); gdi('Chord', dc, 32, 32, 60, 60, 60, 46, 32, 32); gdi('EndPath', dc); gdi('StrokeAndFillPath', dc); }),
  'lines': dc => { gdi('SelectObject', dc, gdi('CreatePen', 0, 1, 0xFF00FF)); gdi('MoveToEx', dc, 3, 3, 0); gdi('LineTo', dc, 40, 3); gdi('LineTo', dc, 40, 50); gdi('ArcTo', dc, 10, 10, 50, 50, 50, 30, 10, 30); gdi('LineTo', dc, 1, 1); },
  'wide pen': dc => { gdi('SelectObject', dc, gdi('CreatePen', 0, 5, 0x0000FF)); gdi('MoveToEx', dc, 10, 10, 0); gdi('LineTo', dc, 40, 30); },
  'polygons': dc => { gdi('Polygon', dc, ints([5, 5, 50, 5, 50, 50, 5, 50]), 4); withBrush(dc, 0xFF, () => gdi('PolyPolygon', dc, ints([5, 5, 20, 5, 20, 20, 5, 20, 30, 30, 50, 30, 50, 50, 30, 50]), ints([4, 4]), 2)); },
  'points in turn': dc => { gdi('Polyline', dc, ints([1, 1, 30, 1, 30, 20]), 3); gdi('MoveToEx', dc, 5, 40, 0); gdi('PolylineTo', dc, ints([20, 50, 40, 41]), 2); gdi('PolyPolyline', dc, ints([1, 60, 9, 60, 20, 60, 30, 55]), ints([2, 2]), 2); },
  'pixels': dc => { gdi('SetPixel', dc, 7, 9, 0x445566); gdi('SetPixelV', dc, 8, 9, 0x010203); },
  'flood fill': dc => { gdi('Rectangle', dc, 5, 5, 40, 40); withBrush(dc, 0xFF, () => gdi('ExtFloodFill', dc, 20, 20, 0, 0)); },
  'regions': dc => {
    const region = gdi('CreateRectRgn', 2, 2, 30, 30), hole = gdi('CreateRectRgn', 10, 10, 20, 20);
    gdi('CombineRgn', region, region, hole, 4);
    gdi('FillRgn', dc, region, gdi('CreateSolidBrush', 0x808000));
    gdi('FrameRgn', dc, hole, gdi('CreateSolidBrush', 0xFF), 2, 2);
    gdi('InvertRgn', dc, gdi('CreateRectRgn', 25, 25, 50, 50));
  },
  'clipping': dc => {
    gdi('SelectClipRgn', dc, gdi('CreateRectRgn', 10, 10, 40, 40));
    gdi('ExcludeClipRect', dc, 15, 15, 25, 25);
    gdi('PatBlt', dc, 0, 0, SIZE, SIZE, 0x42);
    gdi('SelectClipRgn', dc, 0);
    gdi('PatBlt', dc, 50, 50, 5, 5, 0x42);
  },
  'states': dc => {
    gdi('SaveDC', dc);
    gdi('SetViewportOrgEx', dc, 10, 12, 0);
    gdi('SelectObject', dc, gdi('CreateSolidBrush', 0x00FF00));
    gdi('PatBlt', dc, 0, 0, 8, 8, 0x00F00021);
    gdi('RestoreDC', dc, 1);
    gdi('PatBlt', dc, 0, 0, 8, 8, 0x42);
    gdi('SetROP2', dc, 7);
    withBrush(dc, 0xFF, () => gdi('Rectangle', dc, 4, 4, 30, 30));
  },
  'mapping mode': dc => {
    gdi('SetMapMode', dc, 8);
    gdi('SetWindowExtEx', dc, 100, 100, 0);
    gdi('SetViewportExtEx', dc, 50, 50, 0);
    gdi('SetWindowOrgEx', dc, 10, 20, 0);
    gdi('Rectangle', dc, 20, 30, 80, 90);
  },
  'millimetres': dc => { gdi('SetMapMode', dc, 2); withBrush(dc, 0x8000, () => gdi('Rectangle', dc, 20, -20, 200, -160)); },
  'path': dc => {
    gdi('SelectObject', dc, gdi('CreateSolidBrush', 0xCC6600));
    gdi('BeginPath', dc);
    gdi('MoveToEx', dc, 5, 5, 0);
    gdi('LineTo', dc, 50, 10);
    gdi('PolyBezierTo', dc, ints([60, 30, 40, 50, 20, 55]), 3);
    gdi('CloseFigure', dc);
    gdi('EndPath', dc);
    gdi('StrokeAndFillPath', dc);
  },
  'path as clipping': dc => { gdi('BeginPath', dc); gdi('Ellipse', dc, 5, 5, 50, 50); gdi('EndPath', dc); gdi('SelectClipPath', dc, 5); gdi('PatBlt', dc, 0, 0, SIZE, SIZE, 0x42); },
  'pictures': dc => { gdi('BitBlt', dc, 10, 10, 20, 20, source, 0, 0, 0x00CC0020); gdi('BitBlt', dc, 40, 10, 6, 6, source, 1, 2, 0x008800C6); gdi('StretchBlt', dc, 10, 40, 16, 16, source, 1, 2, 8, 8, 0x00CC0020); },
  'DIBs': dc => { gdi('StretchDIBits', dc, 4, 4, 2, 2, 0, 0, 2, 2, bits, dib, 0, 0x00CC0020); gdi('SetDIBitsToDevice', dc, 9, 9, 2, 2, 0, 0, 0, 2, bits, dib, 0); },
  'pattern brush': dc => { const brush = gdi('CreatePatternBrush', gdi('CreateDIBitmap', dc, dib, 4, bits, dib, 0)); gdi('SelectObject', dc, brush); gdi('PatBlt', dc, 4, 4, 20, 20, 0x00F00021); },
  'mask': dc => gdi('MaskBlt', dc, 8, 8, 8, 8, source, 0, 0, stripes, 0, 0, 0xAACC0020),
  'parallelogram': dc => gdi('PlgBlt', dc, ints([10, 10, 30, 14, 6, 34]), source, 0, 0, 8, 8, 0, 0, 0),
  'USER32': dc => { user('FillRect', dc, ints([3, 3, 20, 20]), 16); user('FrameRect', dc, ints([22, 3, 40, 20]), gdi('CreateSolidBrush', 0xFF)); user('InvertRect', dc, ints([10, 10, 30, 30])); },
};
const record = (draw, frame = FRAME, about = 0) => { const dc = gdi('CreateEnhMetaFileA', 0, 0, frame, about); draw(dc); return gdi('CloseEnhMetaFile', dc); };
const difference = (a, b) => { const at = a.findIndex((color, i) => color !== b[i]); return at < 0 ? '' : `pixel ${at % SIZE},${Math.floor(at / SIZE)} is ${b[at].toString(16)} instead of ${a[at].toString(16)}`; };
for (const [name, draw] of Object.entries(scenes)) {
  const direct = picture(), played = picture(), again = picture(), old = picture(), recording = gdi('CreateEnhMetaFileA', 0, 0, FRAME, 0);
  same(gdi('GetObjectType', recording), 12, `${name}: type of the device context`);
  draw(direct);
  draw(recording);
  const file = gdi('CloseEnhMetaFile', recording), size = gdi('GetEnhMetaFileBits', file, 0, 0), copy = emu.allocHeap(size);
  same([gdi('GetObjectType', file), gdi('GetEnhMetaFileBits', file, size, copy), memory.readU32(copy + 48)], [13, size, size], `${name}: size`);
  const second = gdi('SetEnhMetaFileBits', size, copy), expected = pixels(plain(direct));
  check(gdi('DeleteEnhMetaFile', file) === 1 && gdi('PlayEnhMetaFile', played, second, WHOLE) === 1, `${name}: played`);
  if (name !== 'pattern brush') check(expected.some((color, i) => color !== white[i]), `${name}: draws something`);
  check(!difference(expected, pixels(played)), `${name}: ${difference(expected, pixels(played))}`);
  // Played into another one
  gdi('PlayEnhMetaFile', again, record(dc => gdi('PlayEnhMetaFile', dc, second, WHOLE)), WHOLE);
  check(!difference(expected, pixels(again)), `${name}, twice: ${difference(expected, pixels(again))}`);
  gdi('SetMapMode', old, 1);
  same(gdi('PatBlt', old, 0, 0, 1, 1, 0x42), 1, 'the device context can be used afterwards');
}

// Masks
{
  const dc = picture(), dark = picture();
  gdi('PatBlt', dark, 0, 0, SIZE, SIZE, 0x42);
  gdi('MaskBlt', dc, 8, 8, 8, 8, dark, 0, 0, stripes, 0, 0, 0xAACC0020);
  same([gdi('GetPixel', dc, 11, 9), gdi('GetPixel', dc, 12, 9), pixels(dc).filter(color => !color).length], [0, 0xFFFFFF, 32], 'MaskBlt');
  gdi('MaskBlt', dc, 30, 8, 8, 8, dark, 0, 0, stripes, 0, 0, 0x55CC0020);
  same([gdi('GetPixel', dc, 33, 9), gdi('GetPixel', dc, 35, 9)], [0, 0], 'another operation outside of the mask');
  const turned = picture();
  gdi('SetPixel', turned, 0, 0, 0xFF);
  const to = picture();
  gdi('PlgBlt', to, ints([20, 10, 20, 20, 10, 10]), turned, 0, 0, 10, 10, 0, 0, 0);
  same([gdi('GetPixel', to, 19, 10), pixels(to).filter(color => color === 0xFF).length], [0xFF, 1], 'PlgBlt turns a picture');
}

// Header
{
  const file = record(dc => { gdi('SelectObject', dc, gdi('CreateSolidBrush', 1)); gdi('Rectangle', dc, 10, 20, 31, 41); }, 0, text('Program\0Drawing'));
  const header = emu.allocHeap(108), room = emu.allocHeap(64);
  same(gdi('GetEnhMetaFileHeader', file, 108, header), 108, 'GetEnhMetaFileHeader');
  const at = offset => memory.readI32(header + offset);
  same([at(0), at(8), at(12), at(16), at(20)], [1, 10, 20, 30, 40], 'bounds');
  same([at(24), at(28), at(32), at(36)], [400, 800, 1200, 1600], 'frame');
  same([at(52), memory.readU16(header + 56), at(72), at(76), at(80), at(84)], [5, 2, 800, 600, 320, 240], 'records, handles and device');
  same([gdi('GetEnhMetaFileDescriptionA', file, 64, room), String.fromCharCode(...memory.slice(room, 17))], [17, 'Program\0Drawing\0\0'], 'description');
  same(gdi('GetEnhMetaFileDescriptionW', record(() => {}), 0, 0), 0, 'no description');
  const palette = gdi('CreatePalette', ints([0x300 | 2 << 16, 0x112233, 0x445566])), colored = record(dc => { gdi('SelectPalette', dc, palette, 0); gdi('RealizePalette', dc); });
  same([gdi('GetEnhMetaFilePaletteEntries', colored, 0, 0), gdi('GetEnhMetaFilePaletteEntries', colored, 2, room), memory.readU32(room + 4)], [2, 2, 0x445566], 'palette');
}
// Scaling, as the box demands it
{
  const file = record(dc => withBrush(dc, 0xFF, () => gdi('PatBlt', dc, 8, 8, 16, 16, 0x00F00021))), small = picture(), count = dc => pixels(dc).filter(color => color === 0xFF).length;
  gdi('PlayEnhMetaFile', small, file, ints([0, 0, 32, 32]));
  same([count(small), gdi('GetPixel', small, 4, 4), gdi('GetPixel', small, 12, 12)], [64, 0xFF, 0xFFFFFF], 'half the size');
  const mapped = picture();
  gdi('SetMapMode', mapped, 8);
  gdi('SetWindowExtEx', mapped, 1, 1, 0);
  gdi('SetViewportExtEx', mapped, 2, 2, 0);
  gdi('PlayEnhMetaFile', mapped, file, ints([0, 0, 32, 32]));
  plain(mapped);
  same([count(mapped), gdi('GetPixel', mapped, 10, 10)], [256, 0xFF], 'in the units of the device context');
}
// Text: the call that playing makes
{
  const calls = [], def = emu.apiDefs.get('GDI32.DLL:ExtTextOutW');
  const file = record(dc => { gdi('ExtTextOutA', dc, 5, 6, 2, ints([1, 2, 30, 40]), text('abc'), 3, ints([7, 8, 9])); gdi('TextOutA', dc, 11, 12, text('hello'), 5); });
  def.handler = () => {
    const arg = i => emu.readArg(i) | 0;
    calls.push([arg(1), arg(2), arg(3), arg(4) ? memory.readI32(arg(4) + 8) : 0, Array.from({ length: arg(6) }, (_, i) => String.fromCharCode(memory.readU16(arg(5) + i * 2))).join(''), arg(7) ? memory.readU32(arg(7)) : 0]);
    return 1;
  };
  gdi('PlayEnhMetaFile', picture(), file, WHOLE);
  same(calls[0], [5, 6, 2, 30, 'abc', 7], 'ExtTextOut');
  same(calls[1]?.slice(0, 5), [11, 12, 0, 0, 'hello'], 'TextOut');
}
// From and to the older format
{
  const draw = dc => { gdi('SetMapMode', dc, 8); gdi('SetWindowExtEx', dc, SIZE, SIZE, 0); withBrush(dc, 0xFF, () => gdi('Rectangle', dc, 8, 8, 40, 40)); };
  const old = gdi('CreateMetaFileA', 0);
  draw(old);
  const file = gdi('CloseMetaFile', old), size = gdi('GetMetaFileBitsEx', file, 0, 0), data = emu.allocHeap(size), direct = picture(), played = picture(), back = picture();
  gdi('GetMetaFileBitsEx', file, size, data);
  withBrush(direct, 0xFF, () => gdi('Rectangle', direct, 8, 8, 40, 40));
  const converted = gdi('SetWinMetaFileBits', size, data, 0, ints([8, SIZE * 40, SIZE * 40, 0]));
  gdi('PlayEnhMetaFile', played, converted, WHOLE);
  check(!difference(pixels(direct), pixels(played)), `SetWinMetaFileBits: ${difference(pixels(direct), pixels(played))}`);
  const length = gdi('GetWinMetaFileBits', converted, 0, 0, 8, 0), buffer = emu.allocHeap(length);
  same(gdi('GetWinMetaFileBits', converted, length, buffer, 8, 0), length, 'GetWinMetaFileBits');
  gdi('SetMapMode', back, 8);
  gdi('SetViewportExtEx', back, SIZE, SIZE, 0);
  gdi('PlayMetaFile', back, gdi('SetMetaFileBitsEx', length, buffer));
  gdi('SetMapMode', back, 1);
  gdi('SetWindowOrgEx', back, 0, 0, 0);
  check(!difference(pixels(direct), pixels(back)), `and back: ${difference(pixels(direct), pixels(back))}`);
}

log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
