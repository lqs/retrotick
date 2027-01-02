/**
 * Paths of GDI32: recording, GetPath, filling, stroking, widening and regions.
 *
 * Run: timeout 20 npx tsx tests/test-paths.mjs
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
let heap = 0x200000;
emu.allocHeap = size => { const p = heap; heap += (size + 15) & ~15; return p; };
registerUser32(emu);
registerGdi32(emu);
const { memory } = emu;
const gdi = (name, ...args) => emu.callApi(`GDI32.DLL:${name}`, ...args);
const ints = values => { const p = emu.allocHeap(values.length * 4); values.forEach((v, i) => memory.writeU32(p + i * 4, v >>> 0)); return p; };
const SIZE = 64, MOVE = 6, LINE = 2, CURVE = 4, CLOSE = 1, WINDING = 2, RGN_AND = 1, RGN_COPY = 5;
function picture() {
  const dc = gdi('CreateCompatibleDC', 0);
  gdi('SelectObject', dc, gdi('CreateBitmap', SIZE, SIZE, 1, 32, 0));
  gdi('PatBlt', dc, 0, 0, SIZE, SIZE, 0x00FF0062);
  return dc;
}
const pixels = dc => Array.from({ length: SIZE * SIZE }, (_, i) => gdi('GetPixel', dc, i % SIZE, Math.floor(i / SIZE)));
const drawn = dc => pixels(dc).filter(color => color !== 0xFFFFFF).length;
function path(dc, draw, keep = false) {
  check(gdi('BeginPath', dc) === 1, 'BeginPath');
  draw();
  check(gdi('EndPath', dc) === 1, 'EndPath');
  if (keep) return undefined;
  return read(dc);
}
function read(dc) {
  const count = gdi('GetPath', dc, 0, 0, 0) | 0, points = emu.allocHeap(count * 8 + 8), types = emu.allocHeap(count + 8);
  same(gdi('GetPath', dc, points, types, count) | 0, count, 'GetPath');
  return Array.from({ length: count }, (_, i) => [memory.readI32(points + i * 8), memory.readI32(points + i * 8 + 4), memory.readU8(types + i)]);
}
const area = region => {
  const size = gdi('GetRegionData', region, 0, 0), at = emu.allocHeap(size);
  gdi('GetRegionData', region, size, at);
  let sum = 0;
  for (let i = 0; i < memory.readU32(at + 8); i++) {
    const [l, t, r, b] = [0, 1, 2, 3].map(side => memory.readI32(at + 32 + i * 16 + side * 4));
    sum += (r - l) * (b - t);
  }
  return sum;
};
const near = (actual, expected, off, message) => check(Math.abs(actual - expected) <= off, `${message}: ${actual} instead of about ${expected}`);

// What is recorded
{
  const dc = picture();
  same(path(dc, () => {
    gdi('MoveToEx', dc, 5, 6, 0);
    gdi('LineTo', dc, 20, 6);
    gdi('LineTo', dc, 20, 30);
    gdi('CloseFigure', dc);
    gdi('LineTo', dc, 1, 2);
  }), [[5, 6, MOVE], [20, 6, LINE], [20, 30, LINE | CLOSE], [20, 30, MOVE], [1, 2, LINE]], 'lines');
  same(drawn(dc), 0, 'nothing is drawn while a path is recorded');
  same(path(dc, () => gdi('Rectangle', dc, 10, 10, 20, 30)), [[19, 10, MOVE], [10, 10, LINE], [10, 29, LINE], [19, 29, LINE | CLOSE]], 'rectangle');
  gdi('SetArcDirection', dc, 2);
  same(gdi('GetArcDirection', dc), 2, 'GetArcDirection');
  same(path(dc, () => gdi('Rectangle', dc, 10, 10, 20, 30)), [[19, 10, MOVE], [19, 29, LINE], [10, 29, LINE], [10, 10, LINE | CLOSE]], 'rectangle the other way');
  gdi('SetArcDirection', dc, 1);
  const ellipse = path(dc, () => gdi('Ellipse', dc, 10, 10, 31, 31));
  same([ellipse.length, ellipse[0], ellipse[3], ellipse[6], ellipse[12]], [13, [30, 20, MOVE], [20, 10, CURVE], [10, 20, CURVE], [30, 20, CURVE | CLOSE]], 'ellipse');
  same(path(dc, () => gdi('RoundRect', dc, 0, 0, 41, 41, 10, 10)).length, 16, 'rounded rectangle');
  const pie = path(dc, () => gdi('Pie', dc, 0, 0, 41, 41, 100, 20, 20, -100));
  same([pie[0], pie[1], pie.at(-1)], [[20, 20, MOVE], [40, 20, LINE], [20, 0, CURVE | CLOSE]], 'pie');
  same(pie.length, 5, 'a quarter is one curve');
  const arc = path(dc, () => gdi('Arc', dc, 0, 0, 41, 41, 20, -100, 100, 20));
  same([arc.length, arc[0], arc.at(-1)], [10, [20, 0, MOVE], [40, 20, CURVE]], 'three quarters of a circle');
  path(dc, () => { gdi('MoveToEx', dc, 0, 0, 0); gdi('ArcTo', dc, 0, 0, 41, 41, 100, 20, 20, -100); });
  const at = ints([0, 0]);
  gdi('GetCurrentPositionEx', dc, at);
  same([memory.readI32(at), memory.readI32(at + 4)], [20, 0], 'ArcTo moves the current position');
  same(path(dc, () => gdi('PolyPolygon', dc, ints([0, 0, 9, 0, 9, 9, 20, 20, 30, 20, 30, 30]), ints([3, 3]), 2)).filter(([, , type]) => type === MOVE).length, 2, 'two polygons');
  const types = emu.allocHeap(8);
  memory.copyFrom(types, Uint8Array.from([MOVE, LINE, CURVE, CURVE, CURVE | CLOSE]));
  same(path(dc, () => gdi('PolyDraw', dc, ints([1, 1, 5, 1, 6, 2, 7, 3, 8, 9]), types, 5)), [[1, 1, MOVE], [5, 1, LINE], [6, 2, CURVE], [7, 3, CURVE], [8, 9, CURVE | CLOSE]], 'PolyDraw');
}
// Errors
{
  const dc = picture(), ERROR_CAN_NOT_COMPLETE = 1003;
  for (const name of ['EndPath', 'CloseFigure', 'FillPath', 'StrokePath', 'StrokeAndFillPath', 'PathToRegion', 'FlattenPath', 'WidenPath']) {
    emu.lastError = 0;
    same([gdi(name, dc), emu.lastError], [0, ERROR_CAN_NOT_COMPLETE], `${name} without a path`);
  }
  same(gdi('GetPath', dc, 0, 0, 0) | 0, -1, 'GetPath without a path');
  path(dc, () => gdi('Rectangle', dc, 1, 1, 9, 9), true);
  same(gdi('GetPath', dc, ints([0, 0]), ints([0]), 1) | 0, -1, 'GetPath without room');
  same([gdi('AbortPath', dc), gdi('FillPath', dc)], [1, 0], 'AbortPath');
  path(dc, () => gdi('Rectangle', dc, 1, 1, 9, 9), true);
  gdi('SaveDC', dc);
  gdi('AbortPath', dc);
  gdi('RestoreDC', dc, -1);
  same(read(dc).length, 4, 'RestoreDC brings the path back');
}
// Filling and regions
{
  const dc = picture(), square = () => gdi('Polygon', dc, ints([10, 10, 30, 10, 30, 30, 10, 30]), 4);
  const inner = () => gdi('Polygon', dc, ints([15, 15, 25, 15, 25, 25, 15, 25]), 4);
  gdi('SelectObject', dc, gdi('CreateSolidBrush', 0x3366CC));
  path(dc, square, true);
  same([gdi('FillPath', dc), drawn(dc), gdi('GetPixel', dc, 10, 10), gdi('GetPixel', dc, 30, 30)], [1, 400, 0x3366CC, 0xFFFFFF], 'FillPath');
  same(gdi('FillPath', dc), 0, 'FillPath uses the path up');
  path(dc, () => { square(); inner(); }, true);
  same(area(gdi('PathToRegion', dc)), 300, 'a hole');
  gdi('SetPolyFillMode', dc, WINDING);
  path(dc, () => { square(); inner(); }, true);
  same(area(gdi('PathToRegion', dc)), 400, 'no hole when winding');
  path(dc, () => gdi('Ellipse', dc, 0, 0, 41, 41), true);
  near(area(gdi('PathToRegion', dc)), Math.PI * 400, 20, 'a circle');

  const clipped = picture();
  path(clipped, () => gdi('Polygon', clipped, ints([10, 10, 30, 10, 30, 30, 10, 30]), 4), true);
  same(gdi('SelectClipPath', clipped, RGN_COPY), 1, 'SelectClipPath');
  path(clipped, () => gdi('Polygon', clipped, ints([20, 20, 60, 20, 60, 60, 20, 60]), 4), true);
  gdi('SelectClipPath', clipped, RGN_AND);
  gdi('PatBlt', clipped, 0, 0, SIZE, SIZE, 0x00000042);
  same(drawn(clipped), 100, 'two paths as clipping');
}
// Lines
{
  const dc = picture();
  path(dc, () => { gdi('MoveToEx', dc, 5, 5, 0); gdi('LineTo', dc, 15, 5); gdi('LineTo', dc, 15, 15); }, true);
  gdi('StrokePath', dc);
  same(drawn(dc), 20, 'thin lines');
  const log2 = ints([0, 0x0000FF, 0]), GEOMETRIC = 0x10000, FLAT = 0x200, SQUARE = 0x100, MITER = 0x2000, BEVEL = 0x1000;
  const widened = (style, draw) => {
    const own = picture();
    gdi('SelectObject', own, gdi('ExtCreatePen', GEOMETRIC | style, 10, log2, 0, 0));
    path(own, () => draw(own), true);
    same(gdi('WidenPath', own), 1, 'WidenPath');
    gdi('SetPolyFillMode', own, WINDING);
    return area(gdi('PathToRegion', own));
  };
  const line = own => { gdi('MoveToEx', own, 20, 30, 0); gdi('LineTo', own, 40, 30); };
  const corner = own => { line(own); gdi('LineTo', own, 40, 50); };
  same(widened(FLAT, line), 200, 'flat ends');
  same(widened(SQUARE, line), 300, 'square ends');
  near(widened(0, line), 200 + Math.PI * 25, 10, 'round ends');
  same(widened(FLAT | MITER, corner), 200 + 200 + 25 - 25, 'a mitered corner');
  near(widened(FLAT | BEVEL, corner), 375 + 12.5, 6, 'a beveled corner');
  near(widened(FLAT, corner), 375 + Math.PI * 25 / 4, 6, 'a round corner');
  same(widened(FLAT | MITER, own => gdi('Polygon', own, ints([10, 10, 40, 10, 40, 40, 10, 40]), 4)), 1600 - 400, 'a frame');
  const wide = picture();
  gdi('SelectObject', wide, gdi('ExtCreatePen', GEOMETRIC | FLAT, 10, log2, 0, 0));
  path(wide, () => line(wide), true);
  same([gdi('StrokePath', wide), drawn(wide), gdi('GetPixel', wide, 25, 30)], [1, 200, 0x0000FF], 'StrokePath with a wide pen');
  const thin = picture();
  path(thin, () => line(thin), true);
  same(gdi('WidenPath', thin), 0, 'WidenPath needs a wide pen');
}
// Flattening and logical units
{
  const dc = picture();
  path(dc, () => gdi('Ellipse', dc, 0, 0, 41, 41), true);
  same(gdi('FlattenPath', dc), 1, 'FlattenPath');
  const flat = read(dc);
  check(flat.length > 13 && flat.every(([x, y, type]) => !(type & CURVE && type !== MOVE) && Math.abs(Math.hypot(x - 20, y - 20) - 20) < 1.2), 'a circle of lines');
  gdi('SetMapMode', dc, 8);
  gdi('SetWindowExtEx', dc, 10, 10, 0);
  gdi('SetViewportExtEx', dc, 20, 20, 0);
  gdi('SetViewportOrgEx', dc, 3, 4, 0);
  same(path(dc, () => gdi('Polyline', dc, ints([1, 1, 7, 9]), 2)), [[1, 1, MOVE], [7, 9, LINE]], 'logical units');
  gdi('SetMapMode', dc, 1);
  gdi('SetViewportOrgEx', dc, 0, 0, 0);
  same(read(dc), [[5, 6, MOVE], [17, 22, LINE]], 'are kept as pixels');
  const limit = ints([0]), bits = new Uint32Array(Float32Array.of(4).buffer)[0];
  same([gdi('SetMiterLimit', dc, bits, 0), gdi('GetMiterLimit', dc, limit), memory.readU32(limit) === bits], [1, 1, true], 'miter limit');
}

log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
