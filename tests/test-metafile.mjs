/**
 * Windows metafiles: what is drawn in a metafile and played must look like the same calls made directly.
 *
 * Run: timeout 20 npx tsx tests/test-metafile.mjs
 */
import { installSoftCanvas, SoftCanvas } from './soft-canvas.mjs';
import { Emulator } from '../src/lib/emu/emulator.ts';
import { registerGdi32 } from '../src/lib/emu/win32/gdi32/index.ts';
import { registerUser32 } from '../src/lib/emu/win32/user32/index.ts';

let passed = 0, failed = 0;
function check(ok, message) {
  if (ok) passed++;
  else { failed++; console.error(`  FAIL: ${message}`); }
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
const text = s => { const p = emu.allocHeap(s.length + 1); memory.writeCString(p, s); return p; };

const SIZE = 64;
/** A device context with a white picture of its own */
function picture() {
  const dc = gdi('CreateCompatibleDC', 0), bitmap = gdi('CreateBitmap', SIZE, SIZE, 1, 32, 0);
  gdi('SelectObject', dc, bitmap);
  gdi('PatBlt', dc, 0, 0, SIZE, SIZE, 0x00FF0062);
  return dc;
}
const pixels = dc => Array.from({ length: SIZE * SIZE }, (_, i) => gdi('GetPixel', dc, i % SIZE, Math.floor(i / SIZE)));

const source = picture();
gdi('SetPixel', source, 1, 2, 0x112233);
gdi('SetPixel', source, 5, 6, 0x0000FF);
const dib = ints([40, 2, 2, 1 | (24 << 16), 0, 16, 0, 0, 0, 0]), bits = emu.allocHeap(16);
memory.copyFrom(bits, Uint8Array.from([1, 2, 3, 40, 50, 60, 0, 0, 70, 80, 90, 255, 0, 0, 0, 0]));

const scenes = {
  'filled rectangle': dc => {
    const brush = gdi('CreateSolidBrush', 0x3366CC), old = gdi('SelectObject', dc, brush);
    gdi('Rectangle', dc, 4, 5, 30, 40);
    gdi('SelectObject', dc, old);
    gdi('DeleteObject', brush);
    gdi('Rectangle', dc, 35, 5, 60, 20);
  },
  'two brushes in the same place': dc => {
    for (const [i, color] of [0x0000FF, 0x00FF00, 0xFF0000].entries()) {
      const brush = gdi('CreateSolidBrush', color);
      user('FillRect', dc, ints([i * 10, i * 5, i * 10 + 15, 50]), brush);
      gdi('DeleteObject', brush);
    }
  },
  'system colour': dc => user('FillRect', dc, ints([3, 3, 20, 20]), 16),
  'lines': dc => {
    const pen = gdi('CreatePen', 0, 1, 0xFF00FF);
    gdi('SelectObject', dc, pen);
    gdi('MoveToEx', dc, 3, 3, 0);
    gdi('LineTo', dc, 40, 3);
    gdi('LineTo', dc, 40, 50);
  },
  'pixels': dc => { gdi('SetPixel', dc, 7, 9, 0x445566); gdi('SetPixelV', dc, 8, 9, 0x010203); },
  'polygon': dc => gdi('Polygon', dc, ints([5, 5, 50, 5, 50, 50, 5, 50]), 4),
  'polygons': dc => gdi('PolyPolygon', dc, ints([5, 5, 20, 5, 20, 20, 5, 20, 30, 30, 50, 30, 50, 50, 30, 50]), ints([4, 4]), 2),
  'region': dc => {
    const region = gdi('CreateRectRgn', 2, 2, 30, 30), hole = gdi('CreateRectRgn', 10, 10, 20, 20), brush = gdi('CreateSolidBrush', 0x808000);
    gdi('CombineRgn', region, region, hole, 4);
    gdi('FillRgn', dc, region, brush);
  },
  'picture': dc => { gdi('BitBlt', dc, 10, 10, 20, 20, source, 0, 0, 0x00CC0020); },
  'part of a picture': dc => { gdi('BitBlt', dc, 10, 10, 6, 6, source, 1, 2, 0x00CC0020); },
  'DIB': dc => { gdi('StretchDIBits', dc, 4, 4, 2, 2, 0, 0, 2, 2, bits, dib, 0, 0x00CC0020); },
  'DIB lines': dc => { gdi('SetDIBitsToDevice', dc, 9, 9, 2, 2, 0, 0, 0, 2, bits, dib, 0); },
  'moved origin': dc => { gdi('SetViewportOrgEx', dc, 10, 12, 0); gdi('PatBlt', dc, 0, 0, 8, 8, 0x00000042); },
};
for (const [name, draw] of Object.entries(scenes)) {
  const direct = picture(), played = picture(), recording = gdi('CreateMetaFileA', 0);
  check(gdi('GetObjectType', recording) === 4, `${name}: type of the device context`);
  draw(direct);
  draw(recording);
  const file = gdi('CloseMetaFile', recording);
  check(file !== 0, `${name}: metafile made`);
  // Through its bytes, as programs store it
  const size = gdi('GetMetaFileBitsEx', file, 0, 0), copy = emu.allocHeap(size);
  gdi('GetMetaFileBitsEx', file, size, copy);
  check(memory.readU32(copy + 6) * 2 === size, `${name}: size in the header`);
  const again = gdi('SetMetaFileBitsEx', size, copy);
  check(gdi('DeleteMetaFile', file) === 1 && gdi('PlayMetaFile', played, again) === 1, `${name}: played`);
  const white = pixels(picture()), expected = pixels(direct), actual = pixels(played);
  check(expected.some((color, i) => color !== white[i]), `${name}: draws something`);
  const wrong = expected.findIndex((color, i) => color !== actual[i]);
  check(wrong < 0, `${name}: pixel ${wrong % SIZE},${Math.floor(wrong / SIZE)} is ${actual[wrong]?.toString(16)} instead of ${expected[wrong]?.toString(16)}`);
}

// The arguments of text, whose looks depend on the fonts of the computer
{
  const recording = gdi('CreateMetaFileA', 0), calls = [];
  gdi('ExtTextOutA', recording, 5, -6, 2, ints([1, 2, 3, 4]), text('abc'), 3, ints([7, 8, 9]));
  gdi('TextOutA', recording, 11, 12, text('hello'), 5);
  const file = gdi('CloseMetaFile', recording), dc = picture();
  for (const name of ['ExtTextOutA', 'TextOutA']) {
    const def = emu.apiDefs.get(`GDI32.DLL:${name}`);
    def.handler = () => {
      const arg = i => emu.readArg(i) | 0;
      if (name === 'TextOutA') calls.push([arg(1), arg(2), memory.readCString(arg(3)).slice(0, arg(4))]);
      else calls.push([arg(1), arg(2), arg(3), ...[0, 1, 2, 3].map(i => memory.readU32(arg(4) + i * 4)), String.fromCharCode(...memory.slice(arg(5), arg(6))), ...[0, 1, 2].map(i => memory.readU32(arg(7) + i * 4))]);
      return 1;
    };
  }
  gdi('PlayMetaFile', dc, file);
  check(JSON.stringify(calls) === JSON.stringify([[5, -6, 2, 1, 2, 3, 4, 'abc', 7, 8, 9], [11, 12, 'hello']]), `text: ${JSON.stringify(calls)}`);
}
check(gdi('SetMetaFileBitsEx', 40, bits) === 0, 'other data is no metafile');

log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
