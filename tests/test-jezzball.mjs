// JEZZBALL.EXE headless test — reach the message loop
import { readFileSync } from 'fs';
import { Emulator } from '../src/lib/emu/emulator.ts';
import { parsePE } from '../src/lib/pe/index.ts';

const noop = () => {};
const mockCtx = {
  fillRect: noop, clearRect: noop, strokeRect: noop,
  fillText: noop, strokeText: noop, measureText: () => ({ width: 8 }),
  drawImage: noop, putImageData: noop, getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
  save: noop, restore: noop, translate: noop, scale: noop, rotate: noop,
  setTransform: noop, resetTransform: noop, transform: noop,
  getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
  arc: noop, arcTo: noop, rect: noop, ellipse: noop,
  fill: noop, stroke: noop, clip: noop,
  createLinearGradient: () => ({ addColorStop: noop }),
  createRadialGradient: () => ({ addColorStop: noop }),
  createPattern: () => null,
  font: '', textAlign: 'left', textBaseline: 'top',
  fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter',
  globalAlpha: 1, globalCompositeOperation: 'source-over',
  imageSmoothingEnabled: true, shadowBlur: 0, shadowColor: 'transparent',
  canvas: null,
};
const mockCanvas = {
  width: 640, height: 480,
  getContext: () => mockCtx,
  toDataURL: () => 'data:image/png;base64,',
  addEventListener: noop,
  removeEventListener: noop,
  style: { cursor: 'default' },
  parentElement: { style: { cursor: 'default' } },
};
mockCtx.canvas = mockCanvas;

globalThis.document = { createElement: () => mockCanvas, title: '' };
globalThis.OffscreenCanvas = class {
  constructor(w, h) { this.width = w; this.height = h; }
  getContext() { return { ...mockCtx, canvas: this }; }
};
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.Image = class { set src(_) {} };
Object.assign(URL, { createObjectURL: () => 'blob:mock', revokeObjectURL: noop });
globalThis.Blob = class { constructor() {} };

function readToArrayBuffer(path) {
  const b = readFileSync(path);
  const ab = new ArrayBuffer(b.byteLength);
  new Uint8Array(ab).set(b);
  return ab;
}

const realArrayBuffer = readToArrayBuffer('examples/JEZZBALL.EXE');
const peInfo = parsePE(realArrayBuffer);

const emu = new Emulator();
emu.screenWidth = 640;
emu.screenHeight = 480;
emu.exeName = 'JEZZBALL.EXE';
emu.exePath = 'C:\\JEZZBALL.EXE';

emu.traceApi = true;
await emu.load(realArrayBuffer, peInfo, mockCanvas);
emu.run();

const MAX_TICKS = 5000;
let ticks = 0;
while (!emu.waitingForMessage && !emu.halted && ticks < MAX_TICKS) {
  emu.tick();
  ticks++;
}

if (emu.waitingForMessage) {
  console.log(`[TEST] SUCCESS: Reached message loop after ${ticks} ticks`);

  const mainWnd = emu.handles.get(emu.mainWindow);
  console.log(`[TEST] MainWindow: 0x${emu.mainWindow?.toString(16)} class=${mainWnd?.classInfo?.className} title="${mainWnd?.text || ''}" children=${mainWnd?.childList?.length}`);

  if (mainWnd?.childList) {
    for (const ch of mainWnd.childList) {
      const w = emu.handles.get(ch);
      if (!w) continue;
      const cn = w.classInfo?.className || '?';
      console.log(`  child 0x${ch.toString(16)} class="${cn}" text="${w.text || ''}" vis=${w.visible} pos=(${w.x},${w.y}) size=${w.width}x${w.height} controlId=${w.controlId}`);
    }
  }
  process.exit(0);
} else if (emu.halted) {
  console.error(`[TEST] HALTED after ${ticks} ticks`);
  console.error(`[TEST] Halt reason: ${emu.haltReason}`);
  process.exit(1);
} else {
  console.error(`[TEST] TIMEOUT after ${MAX_TICKS} ticks`);
  const cpu = emu.cpu;
  console.error(`CS:IP=${cpu.cs.toString(16)}:${(cpu.eip & 0xFFFF).toString(16)}`);
  process.exit(1);
}
