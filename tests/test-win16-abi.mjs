/**
 * Win16 API contract tests: ordinals and PASCAL argument sizes, the global heap,
 * atoms, scroll bars, dialog items and KERNEL constant exports.
 *
 * Run: npx tsx tests/test-win16-abi.mjs
 */
import { Emulator } from '../src/lib/emu/emulator.ts';
import { KERNEL_CONSTANTS } from '../src/lib/emu/ne-loader.ts';
import { applyRop2, rop3ToRop2, sourceRop3ToRop2, R2_MERGENOTPEN, R2_NOT, R2_XORPEN, R2_NOTXORPEN, R2_COPYPEN } from '../src/lib/emu/gdi-rop2.ts';
import { createNeMachine } from '../src/lib/emu/machine/ne-machine.ts';
import { LARGE_BLOCK_FIRST_TILE, SELECTOR_SHIFT, SELECTOR_STEP, THUNK_SELECTOR } from '../src/lib/emu/ne-selectors.ts';
import * as win16 from '../src/lib/emu/win16/index.ts';

let passed = 0, failed = 0;
const log = console.log;
const eq = (actual, expected, msg) => {
  if (actual === expected) passed++;
  else { failed++; log(`  FAIL: ${msg} — expected ${expected}, got ${actual}`); }
};

console.log = () => {};
const emu = new Emulator();
const STACK_SELECTOR = 0x17, STACK_BASE = STACK_SELECTOR * 0x10000;
const machine = await createNeMachine();
emu.isNE = true;
emu.memory = machine.memory;
emu.cpu = machine.cpu;
emu.cpu.segBases.set(STACK_SELECTOR, STACK_BASE);
emu.cpu.ss = STACK_SELECTOR;
emu.heapPtr = 0x300000;
emu.virtualPtr = LARGE_BLOCK_FIRST_TILE * 0x10000;
for (const register of Object.values(win16)) register(emu);

const api = (mod, ord) => emu.apiDefs.get(`${mod}:ord_${ord}`);

/** Call with [size, value] arguments in C order (the last one ends up lowest) */
function call(mod, ord, ...args) {
  const SP = 0x8000;
  emu.cpu.reg[4] = SP;
  let off = STACK_BASE + SP + 4;
  for (const [size, value] of [...args].reverse()) {
    if (size === 4) emu.memory.writeU32(off, value >>> 0);
    else emu.memory.writeU16(off, value & 0xFFFF);
    off += size;
  }
  eq(api(mod, ord).stackBytes, off - STACK_BASE - SP - 4, `${mod}.${ord} argument bytes`);
  return api(mod, ord).handler(emu);
}
const w = v => [2, v], d = v => [4, v];

// ---- Argument sizes: ordinal → bytes popped
const SIZES = {
  KERNEL: { 15: 6, 16: 8, 17: 2, 60: 10, 130: 4, 137: 6, 140: 16, 141: 4, 175: 2, 189: 6, 328: 0, 349: 10, 350: 10 },
  USER: {
    61: 14, 62: 8, 63: 4, 64: 10, 65: 12, 93: 10, 94: 8, 95: 10, 96: 8, 97: 6, 98: 4, 99: 8, 115: 4, 153: 12, 185: 22,
    193: 2, 200: 8, 203: 6, 213: 8, 221: 20, 225: 10, 237: 6, 241: 16, 242: 16, 261: 2, 268: 4, 269: 2, 270: 4, 271: 8,
    292: 4, 293: 12, 319: 22, 358: 2, 359: 8, 406: 18, 416: 16, 422: 10, 464: 12, 520: 10,
  },
  GDI: { 56: 30, 63: 8, 155: 4, 308: 8, 309: 22, 310: 14, 311: 18, 353: 2, 373: 4, 374: 2, 439: 32, 443: 28, 451: 12 },
  DDEML: { 2: 16, 3: 4, 7: 16, 11: 28, 14: 24, 21: 10, 22: 8, 23: 18, 27: 14, 36: 8, 37: 4 },
  MMSYSTEM: { 2: 6, 401: 0, 404: 22, 501: 0, 602: 14, 607: 0, 701: 12, 702: 12, 1210: 12, 1220: 6 },
  KEYBOARD: { 4: 14, 128: 2, 131: 4, 133: 10 },
  LZEXPAND: { 1: 4, 3: 2, 4: 8, 5: 8, 6: 2, 7: 0, 8: 4, 9: 0, 10: 8 },
  SOUND: { 3: 4, 8: 8, 16: 4 },
  VER: { 3: 24, 8: 30, 9: 30 },
  SHELL: { 36: 10, 37: 6, 38: 4, 39: 10 },
  TOOLHELP: { 51: 6, 67: 12, 78: 14, 80: 4, 83: 6 },
};
for (const [mod, ords] of Object.entries(SIZES)) {
  for (const [ord, bytes] of Object.entries(ords)) eq(api(mod, ord)?.stackBytes, bytes, `${mod}.${ord} argument bytes`);
}

// ---- Global heap
const lock = h => call('KERNEL', 18, w(h)) >>> 0;
const h1 = call('KERNEL', 15, w(0x40), d(100));
eq(lock(h1), h1 * 0x10000, 'far pointer of a block equals its linear address');
eq(call('KERNEL', 20, w(h1)) >= 100, true, 'GlobalSize');
emu.memory.writeU8(h1 * 0x10000, 0x5A);
const huge = call('KERNEL', 15, w(0), d(200000));
eq(emu.cpu.segBases.get(huge + SELECTOR_STEP), huge * 0x10000 + 0x10000, 'huge block: next selector maps the next 64KB');
emu.memory.writeU8(huge * 0x10000 + 0x10000 + 5, 0x77);
eq(emu.memory.readU8((huge + SELECTOR_STEP) * 0x10000 + 5), 0x77, 'huge block: far pointer of a later selector is a linear address');
const giant = call('KERNEL', 15, w(0), d(1000000));
const giantBase = emu.cpu.segBases.get(giant);
emu.memory.writeU8(giantBase + 0xC0003, 0x66);
eq(emu.memory.readU8((giant + 12 * SELECTOR_STEP) * 0x10000 + 3), 0x66, 'block above 512KB is contiguous through its selectors');
const grown = call('KERNEL', 16, w(h1), d(150000), w(0));
eq(emu.memory.readU8(lock(grown)), 0x5A, 'GlobalReAlloc keeps contents when the block moves');
call('KERNEL', 17, w(grown));
const reused = call('KERNEL', 15, w(0), d(150000));
eq(reused, grown, 'freed selectors are recycled');
eq(emu.memory.readU8(reused * 0x10000), 0, 'recycled block is zeroed');
let hitThunkTile = false;
for (let i = 0; i < 300; i++) if (call('KERNEL', 15, w(0), d(16)) === THUNK_SELECTOR) hitThunkTile = true;
eq(hitThunkTile, false, 'thunk selector is never allocated');

// ---- Constant exports
eq(KERNEL_CONSTANTS.get(113), SELECTOR_SHIFT, '__AHSHIFT');
eq(KERNEL_CONSTANTS.get(114), SELECTOR_STEP, '__AHINCR');
eq(KERNEL_CONSTANTS.get(178), call('KERNEL', 132) & 0xFFFF, '__WINFLAGS matches GetWinFlags');

// ---- Atoms
const buf = call('KERNEL', 15, w(0), d(256));
const BUF = buf * 0x10000, STR = BUF + 128;
const setStr = s => [...s, '\0'].forEach((c, i) => emu.memory.writeU8(STR + i, c.charCodeAt(0)));
setStr('MyAtom');
const atom = call('USER', 268, d(STR));
eq(atom >= 0xC000, true, 'GlobalAddAtom');
setStr('MYATOM');
eq(call('USER', 270, d(STR)), atom, 'GlobalFindAtom ignores case');
eq(call('USER', 271, w(atom), d(BUF), w(32)), 6, 'GlobalGetAtomName length');
eq(emu.memory.readCString(BUF), 'MyAtom', 'GlobalGetAtomName text');
eq(call('USER', 269, w(atom)), 0, 'GlobalDeleteAtom');
eq(call('USER', 270, d(STR)), 0, 'deleted atom is gone');

// ---- Scroll bars and dialog items
const child = emu.handles.alloc('window', { title: '-42abc', style: 0 });
const dlg = emu.handles.alloc('window', { title: '', style: 0, width: 10, height: 10, children: new Map([[7, child]]) });
call('USER', 64, w(dlg), w(1), w(-5), w(50), w(0));
eq(call('USER', 62, w(dlg), w(1), w(20), w(0)), 0, 'SetScrollPos returns the previous position');
eq(call('USER', 63, w(dlg), w(1)), 20, 'GetScrollPos');
call('USER', 65, w(dlg), w(1), d(BUF), d(BUF + 2));
eq(emu.memory.readU16(BUF), 0xFFFB, 'GetScrollRange minimum');
eq(emu.memory.readU16(BUF + 2), 50, 'GetScrollRange maximum');
eq(call('USER', 95, w(dlg), w(7), d(BUF), w(1)), 0xFFD6, 'GetDlgItemInt signed');
eq(emu.memory.readU16(BUF), 1, 'GetDlgItemInt reports success');
eq(call('USER', 93, w(dlg), w(7), d(BUF), w(4)), 3, 'GetDlgItemText truncates');
eq(emu.memory.readCString(BUF), '-42', 'GetDlgItemText text');

// ---- Raster operations
eq(rop3ToRop2(0x00550009), R2_NOT, 'DSTINVERT');
eq(rop3ToRop2(0x005A0049), R2_XORPEN, 'PATINVERT');
eq(rop3ToRop2(0x00F00021), R2_COPYPEN, 'PATCOPY');
eq(rop3ToRop2(0x00CC0020), 0, 'SRCCOPY depends on the source');
eq(sourceRop3ToRop2(0x00BB0226), R2_MERGENOTPEN, 'MERGEPAINT');
eq(sourceRop3ToRop2(0x00CC0020), R2_COPYPEN, 'SRCCOPY');
eq(sourceRop3ToRop2(0x00E20746), 0, 'DSPDxax depends on the brush');
for (const rop of [R2_NOT, R2_XORPEN, R2_NOTXORPEN]) {
  eq(applyRop2(rop, 0xC3, applyRop2(rop, 0xC3, 0x80)), 0x80, `ROP2 ${rop} drawn twice restores the surface`);
}

console.log = log;
log(`[TEST] Results: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
