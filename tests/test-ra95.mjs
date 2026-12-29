// Red Alert 95 through the ring3 v86 kernel: DirectDraw, DirectSound, large archives read in
// pieces. RA95.EXE is a launcher that starts ra95.dat, so ra95.dat is run directly. The game
// has reached its main menu when it keeps drawing and waits for the mouse.

import fs from 'node:fs';
import path from 'node:path';
import { parsePE } from '../src/lib/pe/parse.ts';
import { bootstrapKernelPE } from '../src/lib/emu/v86/kernel-bootstrap.ts';

const FRAMES_WANTED = 60;
const TIMEOUT_MS = 25000;
const FILE_DELAY_MS = 5;

globalThis.requestAnimationFrame ??= (cb) => setTimeout(() => cb(Date.now()), 16);
globalThis.cancelAnimationFrame ??= (id) => clearTimeout(id);

let frames = 0;
const make2dCtx = (cv) => new Proxy({ canvas: cv }, {
    get: (t, k) => {
        if (k === 'canvas') return cv;
        if (k === 'putImageData') return () => { if (cv.isScreen) frames++; };
        if (k === 'getImageData' || k === 'createImageData') {
            return (...a) => { const [w, h] = a.slice(-2); return new ImageData(w || 1, h || 1); };
        }
        if (k === 'measureText') return () => ({ width: 8, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
        return k in t ? t[k] : () => {};
    },
    set: (t, k, v) => { t[k] = v; return true; },
});
globalThis.ImageData ??= class {
    constructor(a, b, c) {
        const own = typeof a !== 'number';
        this.width = own ? b : a;
        this.height = own ? c ?? a.length / 4 / b : b;
        this.data = own ? a : new Uint8ClampedArray(4 * a * b);
    }
};
globalThis.OffscreenCanvas ??= class {
    constructor(w, h) { this.width = w; this.height = h; }
    getContext() { return make2dCtx(this); }
};

const gameDir = new URL('../examples/ra95/', import.meta.url).pathname;
const toArrayBuffer = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const wasmBytes = fs.readFileSync(new URL('../node_modules/v86/build/v86.wasm', import.meta.url));
const ab = toArrayBuffer(fs.readFileSync(path.join(gameDir, 'ra95.dat')));
const { emu, rt } = await bootstrapKernelPE(ab, parsePE(ab), { wasmBytes });

emu.exeName = 'ra95.dat';
emu.exePath = 'D:\\ra95\\ra95.dat';
emu.currentDirs.set('D', 'D:\\ra95');
for (const f of fs.readdirSync(gameDir)) {
    const st = fs.statSync(path.join(gameDir, f));
    if (st.isFile()) emu.fs.virtualFiles.push({ name: `ra95/${f}`, size: st.size });
}
let requests = 0;
emu.fs.onFileRequest = async (name) => {
    requests++;
    await new Promise(r => setTimeout(r, FILE_DELAY_MS));
    return toArrayBuffer(fs.readFileSync(path.join(gameDir, path.basename(name))));
};
emu.fs.onFileSave = () => {};

const screen = { width: 640, height: 480, isScreen: true, style: {} };
screen.getContext = () => make2dCtx(screen);
emu.canvas = screen;
emu.canvasCtx = make2dCtx(screen);

let crash = '';
emu.onCrash = (eip, reason) => { crash = `${eip} ${reason}`; };
const log = console.log;
console.log = (...a) => { if (process.env.RATRACE) log(...a); };

const started = Date.now();
rt.run().catch(e => { crash = String(e); });
const timer = setInterval(() => {
    const pass = frames >= FRAMES_WANTED;
    if (!pass && !crash && !emu.halted && Date.now() - started < TIMEOUT_MS) return;
    clearInterval(timer);
    log(`[RESULT] RA95: ${pass ? 'PASS' : 'FAIL'} (${frames} frames, ${requests} files, ${Date.now() - started} ms${crash && `, ${crash}`}${emu.halted ? `, ended ${emu.exitCode}` : ''})`);
    process.exit(pass ? 0 : 1);
}, 100);
