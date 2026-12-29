/**
 * Win32 query and conversion APIs, called through their real handlers:
 * GetDIBits, GetObjectType, mapping modes, clipping, window lookup, class data,
 * file positions and attributes, SHLWAPI paths, IsTextUnicode, VarBstrFrom*.
 *
 * Run: timeout 20 npx tsx tests/test-win32-queries.mjs
 */
import { installSoftCanvas, SoftCanvas } from './soft-canvas.mjs';
import { Emulator } from '../src/lib/emu/emulator.ts';
import { registerGdi32 } from '../src/lib/emu/win32/gdi32/index.ts';
import { registerUser32 } from '../src/lib/emu/win32/user32/index.ts';
import { registerFile } from '../src/lib/emu/win32/kernel32/file.ts';
import { registerShlwapi } from '../src/lib/emu/win32/shlwapi.ts';
import { registerAdvapi32 } from '../src/lib/emu/win32/advapi32.ts';
import { registerOleaut32 } from '../src/lib/emu/win32/oleaut32.ts';
import { charToCp437 } from '../src/lib/emu/cp437.ts';
import { createDelayedSaver } from '../src/lib/delayed-saver.ts';

let passed = 0, failed = 0;
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a === b) passed++;
  else { failed++; console.error(`  FAIL: ${msg}: expected ${b}, got ${a}`); }
}

installSoftCanvas(800, 600);
const log = console.log;
console.log = () => {};

const emu = new Emulator();
emu.peInfo = { resources: null };
emu.cpu = { reg: new Int32Array(8) }; // handlers are called directly
emu.canvas = new SoftCanvas(800, 600);
emu.canvasCtx = emu.canvas.getContext('2d');
emu.screenWidth = 800; emu.screenHeight = 600;
let heap = 0x200000;
emu.allocHeap = size => { const p = heap; heap += (size + 15) & ~15; return p; };
for (const register of [registerGdi32, registerUser32, registerFile, registerShlwapi, registerAdvapi32, registerOleaut32]) register(emu);

const mem = emu.memory;
function call(name, ...args) {
  const key = [...emu.apiDefs.keys()].find(k => k.endsWith(`:${name}`));
  if (!key) throw new Error(`${name} is not registered`);
  const def = emu.apiDefs.get(key);
  eq(def.stackBytes, args.length * 4, `${name} argument bytes`);
  const sp = 0x80000;
  args.forEach((v, i) => mem.writeU32(sp + 4 + i * 4, v >>> 0));
  emu.cpu.reg[4] = sp;
  return def.handler(emu);
}
const ansi = s => { const p = emu.allocHeap(s.length + 1); mem.writeCString(p, s); return p; };
const wide = s => {
  const p = emu.allocHeap(s.length * 2 + 2);
  [...s, '\0'].forEach((c, i) => mem.writeU16(p + i * 2, c.charCodeAt(0)));
  return p;
};
const buf = size => { const p = emu.allocHeap(size); for (let i = 0; i < size; i++) mem.writeU8(p + i, 0); return p; };
const ints = (p, n) => Array.from({ length: n }, (_, i) => mem.readI32(p + i * 4));

// --- GetObjectType ---
const memDC = call('CreateCompatibleDC', 0);
const screenDC = call('GetDC', 0);
eq(call('GetObjectType', memDC), 10, 'memory DC');
eq(call('GetObjectType', screenDC), 3, 'screen DC');
eq(call('GetObjectType', call('GetStockObject', 0)), 2, 'WHITE_BRUSH');
eq(call('GetObjectType', call('GetStockObject', 7)), 1, 'BLACK_PEN');
eq(call('GetObjectType', call('GetStockObject', 13)), 6, 'SYSTEM_FONT');
eq(call('GetObjectType', call('GetStockObject', 15)), 5, 'DEFAULT_PALETTE');
eq(call('GetObjectType', 0x12345), 0, 'not a handle');

// --- GetDIBits: 2x3 bitmap with one colour per row ---
const bitmap = call('CreateCompatibleBitmap', screenDC, 2, 3);
eq(call('GetObjectType', bitmap), 7, 'bitmap');
call('SelectObject', memDC, bitmap);
const dc = emu.getDC(memDC);
['#ff0000', '#00ff00', '#0000ff'].forEach((c, y) => { dc.ctx.fillStyle = c; dc.ctx.fillRect(0, y, 2, 1); });
function header(height, bpp) {
  const p = buf(40 + 1024);
  mem.writeU32(p, 40); mem.writeU32(p + 4, 2); mem.writeU32(p + 8, height >>> 0);
  mem.writeU16(p + 12, 1); mem.writeU16(p + 14, bpp);
  return p;
}
const pixels = buf(64);
const rgb = p => mem.readU32(p) & 0xFFFFFF;
eq(call('GetDIBits', memDC, bitmap, 0, 3, pixels, header(3, 32), 0), 3, 'lines copied');
eq([0, 8, 16].map(o => rgb(pixels + o)), [0x0000FF, 0x00FF00, 0xFF0000], 'bottom-up rows');
call('GetDIBits', memDC, bitmap, 0, 3, pixels, header(-3, 32), 0);
eq([0, 8, 16].map(o => rgb(pixels + o)), [0xFF0000, 0x00FF00, 0x0000FF], 'top-down rows');
eq(call('GetDIBits', memDC, bitmap, 2, 5, pixels, header(3, 32), 0), 1, 'lines are limited to the bitmap');
eq(rgb(pixels), 0xFF0000, 'the first requested line starts the buffer');
const query = header(0, 0);
eq(call('GetDIBits', memDC, bitmap, 0, 0, 0, query, 0) !== 0, true, 'header query');
eq([mem.readU32(query + 4), mem.readU32(query + 8)], [2, 3], 'queried size');
const indexed = header(3, 8);
call('GetDIBits', memDC, bitmap, 0, 3, pixels, indexed, 0);
eq([0, 4, 8].map(o => rgb(indexed + 40 + mem.readU8(pixels + o) * 4)), [0x0000FF, 0x00FF00, 0xFF0000], '8 bpp through the colour table');

// --- Mapping modes ---
const pt = buf(16);
const convert = (name, x, y) => { mem.writeU32(pt, x >>> 0); mem.writeU32(pt + 4, y >>> 0); call(name, memDC, pt, 1); return ints(pt, 2); };
eq(call('GetMapMode', memDC), 1, 'MM_TEXT by default');
call('SetViewportOrgEx', memDC, 10, 20, 0);
eq(convert('LPtoDP', 1, 2), [11, 22], 'origins apply in MM_TEXT');
eq(convert('DPtoLP', 11, 22), [1, 2], 'and back');
call('SetViewportOrgEx', memDC, 0, 0, 0);
eq(call('SetMapMode', memDC, 8), 1, 'SetMapMode returns the old mode');
call('SetWindowExtEx', memDC, 100, 100, 0);
call('SetViewportExtEx', memDC, 400, 0xFFFFFF38, pt); // -200
eq(convert('LPtoDP', 50, 50), [200, -100], 'anisotropic scale');
call('ScaleViewportExtEx', memDC, 1, 2, 1, 2, 0);
call('GetViewportExtEx', memDC, pt);
eq(ints(pt, 2), [200, -100], 'scaled extents');
call('SetMapMode', memDC, 7);
call('SetWindowExtEx', memDC, 100, 100, 0);
call('SetViewportExtEx', memDC, 300, 200, 0);
call('GetViewportExtEx', memDC, pt);
eq(ints(pt, 2), [200, 200], 'isotropic extents are evened out');
call('SetMapMode', memDC, 2);
eq(convert('LPtoDP', 3200, 2400), [800, -600], 'MM_LOMETRIC');
eq(call('SetWindowExtEx', memDC, 7, 7, 0), 1, 'extents of fixed modes stay');
eq(convert('LPtoDP', 3200, 2400), [800, -600], 'MM_LOMETRIC unchanged');
eq(call('SetMapMode', memDC, 99), 0, 'invalid mode');
call('SetMapMode', memDC, 1);

// --- Clipping (soft canvas knows rectangular clips) ---
const paint = c => { dc.ctx.fillStyle = c; dc.ctx.fillRect(0, 0, 2, 3); return [0, 1, 2].map(y => dc.ctx.getImageData(0, y, 1, 1).data[0]); };
paint('#000000');
call('SaveDC', memDC);
call('IntersectClipRect', memDC, 0, 1, 2, 2);
eq(paint('#ff0000'), [0, 255, 0], 'IntersectClipRect');
call('SelectClipRgn', memDC, 0);
eq(paint('#800000'), [128, 128, 128], 'SelectClipRgn(NULL) removes the clip');
call('IntersectClipRect', memDC, 0, 1, 2, 2);
call('RestoreDC', memDC, -1);
eq(paint('#ff0000'), [255, 255, 255], 'RestoreDC removes the clip');
eq(call('ExcludeClipRect', memDC, 0, 0, 1, 1), 3, 'ExcludeClipRect: COMPLEXREGION');
call('SelectClipRgn', memDC, 0);
eq(dc.ctx._stack.length, 0, 'canvas states are balanced');

// --- Windows ---
const WS_CHILD = 0x40000000;
const cls = (className, extra = 0) => ({ className, style: 3, wndProc: 0x401000, cbClsExtra: extra, cbWndExtra: 0, hInstance: 0x400000, hIcon: 5, hCursor: 6, hbrBackground: 7, menuName: 0 });
const mainClass = cls('MainClass', 4);
const win = (classInfo, title, parent, visible, style = parent ? WS_CHILD : 0) =>
  emu.handles.alloc('window', { classInfo, title, parent, visible, style, x: 0, y: 0, width: 50, height: 40, hMenu: 0 });
const top = win(mainClass, 'Main', 0, true);
const panel = win(cls('Panel'), '', top, false);
const leaf = win(cls('BUTTON'), 'OK', panel, true);
const second = win(cls('Panel'), 'Two', top, true);
emu.atomToClassName.set(0xC123, 'MainClass');
eq(call('FindWindowA', ansi('mainclass'), 0), top, 'class names ignore case');
eq(call('FindWindowW', 0, wide('Main')), top, 'by title');
eq(call('FindWindowA', 0xC123, 0), top, 'by atom');
eq(call('FindWindowA', ansi('Panel'), 0), 0, 'children are not top-level');
eq(call('FindWindowExA', top, 0, ansi('Panel'), 0), panel, 'first child');
eq(call('FindWindowExW', top, panel, wide('Panel'), 0), second, 'next child');
eq([call('IsWindow', leaf), call('IsWindow', memDC), call('IsWindow', 0)], [1, 0, 0], 'IsWindow');
eq([top, panel, leaf, second].map(h => call('IsWindowVisible', h)), [1, 0, 0, 1], 'a hidden parent hides its children');
let seen = [];
emu.callCallback = (addr, args) => { seen.push(args); return 1; };
call('EnumChildWindows', top, 0x401000, 99);
eq(seen, [[panel, 99], [leaf, 99], [second, 99]], 'all descendants, two arguments each');
seen = [];
emu.callCallback = (addr, args) => { seen.push(args[0]); return 0; };
call('EnumChildWindows', top, 0x401000, 0);
eq(seen, [panel], 'FALSE stops the enumeration');
eq(call('WindowFromDC', memDC), 0, 'WindowFromDC of a memory DC');

eq(call('GetClassLongA', top, -26), 3, 'GCL_STYLE');
eq(call('GetClassLongW', top, -32), 0xC123, 'GCW_ATOM');
eq(call('SetClassLongA', top, -12, 77), 6, 'SetClassLong returns the old value');
eq(mainClass.hCursor, 77, 'and changes the class');
call('SetClassLongW', top, 0, 0x11223344);
eq(call('GetClassLongW', top, 0), 0x11223344, 'class extra bytes');
eq(call('GetClassLongW', top, 4), 0, 'beyond the extra bytes');

// --- Files ---
const file = emu.handles.alloc('file', { path: 'D:\\A.TXT', pos: 10, size: 100, data: new Uint8Array(100) });
const pos = buf(8);
eq(call('SetFilePointerEx', file, 5, 0, pos, 1), 1, 'relative seek');
eq(ints(pos, 2), [15, 0], 'new position');
eq(call('SetFilePointerEx', file, -101, -1, pos, 2), 0, 'seek before the start');
eq(emu.lastError, 131, 'ERROR_NEGATIVE_SEEK');
emu.additionalFiles.set('data.bin', new ArrayBuffer(1234));
const info = buf(36);
const found = [...['D:\\data.bin', 'data.bin']].find(p => call('GetFileAttributesExA', ansi(p), 0, info));
eq(!!found, true, 'GetFileAttributesEx finds the file');
eq(mem.readU32(info + 32), 1234, 'its size');
eq(call('GetFileAttributesExW', wide('Z:\\none.bin'), 0, info), 0, 'missing file');
eq(call('PathFileExistsW', wide(found ?? '')), 1, 'PathFileExists');
eq(call('PathIsDirectoryA', ansi(found ?? '')), 0, 'a file is no directory');

// --- Paths ---
const tail = (name, s) => { const p = ansi(s); return s.slice(call(name, p) - p); };
eq(tail('PathFindExtensionA', 'C:\\a.b\\c.txt'), '.txt', 'extension');
eq(tail('PathFindExtensionA', 'C:\\a.b\\c'), '', 'no extension');
eq(tail('PathFindFileNameA', 'C:\\dir\\file.x'), 'file.x', 'file name');
eq(tail('PathFindFileNameA', 'C:\\dir\\'), 'dir\\', 'trailing backslash');
eq([call('PathIsUNCA', ansi('\\\\srv\\x')), call('PathIsUNCA', ansi('C:\\x'))], [1, 0], 'UNC');
const strip = s => { const p = wide(s); const r = call('PathStripToRootW', p); return [r, mem.readUTF16String(p)]; };
eq(strip('C:\\a\\b'), [1, 'C:\\'], 'drive root');
eq(strip('\\\\srv\\share\\a'), [1, '\\\\srv\\share'], 'share root');
eq(strip('a\\b'), [0, ''], 'no root');

// --- Text ---
const text = 'Hello world, this is text';
eq(call('IsTextUnicode', wide(text), text.length * 2, 0), 1, 'UTF-16 text');
eq(call('IsTextUnicode', ansi(text + '!'), text.length + 1, 0), 0, 'ANSI text');
const tests = buf(4); mem.writeU32(tests, 0x0008);
eq([call('IsTextUnicode', wide('\uFEFFab'), 6, tests), mem.readU32(tests)], [1, 8], 'signature');

const out = buf(4);
const bstr = (name, ...args) => { call(name, ...args, 0x409, 0, out); return mem.readUTF16String(mem.readU32(out)); };
const f64 = v => [...new Uint32Array(new Float64Array([v]).buffer)];
const f32 = v => new Uint32Array(new Float32Array([v]).buffer)[0];
eq(bstr('VarBstrFromI2', 0xFFFF), '-1', 'I2');
eq(bstr('VarBstrFromI4', 100), '100', 'I4');
eq(bstr('VarBstrFromR4', f32(0.1)), '0.1', 'R4');
eq([0.1, 100, 1e20, 1.5e-7, 0.0001, -2.5].map(v => bstr('VarBstrFromR8', ...f64(v))),
  ['0.1', '100', '1E+20', '1.5E-07', '0.0001', '-2.5'], 'R8');
eq(call('SysStringByteLen', mem.readU32(out)), 8, 'SysStringByteLen');

eq(['a', '\u00E9', '\u00DF', '\u20AC'].map(charToCp437), [0x61, 0x82, 0xE1, undefined], 'CP437');

// --- Delayed saving ---
const saves = [];
const saver = createDelayedSaver('test', async v => { saves.push(v); });
saver.flush();
saver.schedule(() => 1); saver.schedule(() => 2);
saver.flush(); saver.flush();
eq(saves, [2], 'flush saves the last state once');

log(`[TEST] Results: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
