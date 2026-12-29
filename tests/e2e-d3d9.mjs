// Draws with the Direct3D 9 renderer in a real browser and compares the pixels.
// Needs the dev server: npm run dev; node tests/e2e-d3d9.mjs [url]
import { chromium } from 'playwright';
const url = process.argv[2] ?? 'http://localhost:5173/';
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist'] }); const p = await b.newPage(); p.on('pageerror', e => console.log(e.message));
await p.goto(url);
const r = await p.evaluate(async () => {
  const D = '/src/lib/emu/win32/d3d9/'; const { Renderer } = await import(D + 'renderer.ts'); const { DeviceState, stageSlot } = await import(D + 'device-state.ts'); const { Texture, Surface } = await import(D + 'resources.ts'); const { RS, TSS, TS } = await import(D + 'constants.ts');
  const R = new Renderer({}, 64, 64), gl = R.gl; const make = (usage, w = 64, h = 64, format = 21) => new Surface(new Texture({ kind: '2d', format, usage, pool: 0, width: w, height: h, depth: 1, levels: 1 }), 0, 0);
  const target = make(1), depth = make(2, 128, 128, 75); R.targets[0] = target; R.depth = depth;
  let s; const fresh = () => { s = new DeviceState(true); s.countFrom({ renderVersion: fresh.n++, samplerVersion: fresh.n++, vertexConstants: fresh.n++, pixelConstants: fresh.n++ }); s.viewport = { x: 0, y: 0, width: 64, height: 64, near: 0, far: 1 }; s.render[RS.lighting] = 0; R.clear(s, [s.viewport], 7, 0xff000000, 1, 0); }; fresh.n = 10;
  const px = (x, y) => { R.framebuffers.bind([target], null); const o = new Uint8Array(4); gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, o); return [...o].join(); };
  const verts = (list, tex) => { const f = new Float32Array(list.flat().length), u = new Uint32Array(f.buffer); const st = f.length / list.length; list.forEach((v, i) => v.forEach((x, k) => { if (typeof x === 'string') u[i * st + k] = parseInt(x, 16) >>> 0; else f[i * st + k] = x; })); return { data: new Uint8Array(f.buffer), stride: st * 4 }; };
  const out = {};
  fresh(); s.fvf = 0x44; // XYZRHW | DIFFUSE; clockwise on the screen, upper left
  const cw = [[0, 0, .5, 1, 'ffff0000'], [32, 0, .5, 1, 'ffff0000'], [0, 32, .5, 1, 'ffff0000']]; R.draw(s, 4, 0, 3, undefined, verts(cw)); out.rhwRed = [px(0, 0), px(5, 5), px(40, 40), px(5, 60)];
  fresh(); s.fvf = 0x44; R.draw(s, 4, 0, 3, undefined, verts([cw[0], cw[2], cw[1]])); out.culledCcw = px(5, 5);
  fresh(); s.fvf = 0x42; const t = z => [[-1, 1, z, z < .5 ? 'ff00ff00' : 'ff0000ff'], [1, 1, z, z < .5 ? 'ff00ff00' : 'ff0000ff'], [-1, -1, z, z < .5 ? 'ff00ff00' : 'ff0000ff']];
  R.draw(s, 4, 0, 3, undefined, verts(t(.2))); R.draw(s, 4, 0, 3, undefined, verts(t(.8))); out.depthGreen = px(10, 10);
  fresh(); s.fvf = 0x12; s.render[RS.lighting] = 1; const L = new Float32Array(26); new Uint32Array(L.buffer)[0] = 3; L.set([1, .5, 0, 1], 1); L[18] = 1; s.lights[0] = { bytes: new Uint8Array(L.buffer), enabled: true }; const M = new Float32Array(17).fill(1, 0, 4); s.material = new Uint8Array(M.buffer);
  R.draw(s, 4, 0, 3, undefined, verts(t(.2).map(v => [...v.slice(0, 3), 0, 0, -1]))); out.litOrange = px(10, 10);
  fresh(); const tx = new Texture({ kind: '2d', format: 21, usage: 0, pool: 1, width: 2, height: 2, depth: 1, levels: 1 }); tx.contents(tx.level(0, 0)).set([0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 255, 255, 255, 64]); tx.markDirty(tx.level(0, 0)); s.textures[0] = tx; s.samplerVersion++; s.fvf = 0x144;
  s.render[RS.alphaTestEnable] = 1; s.render[RS.alphaFunc] = 7; s.render[RS.alphaRef] = 128; const q = [[0, 0, 0, 1, 'ffffffff', 0, 0], [64, 0, 0, 1, 'ffffffff', 1, 0], [0, 64, 0, 1, 'ffffffff', 0, 1], [64, 64, 0, 1, 'ffffffff', 1, 1]]; R.draw(s, 5, 0, 4, undefined, verts(q)); out.texRGBdiscard = [px(10, 10), px(50, 10), px(10, 50), px(50, 50)];
  // half-pixel: 2x2 area mapped texel to pixel
  fresh(); s.textures[0] = tx; s.samplerVersion++; s.fvf = 0x144; const q2 = q.map(v => [v[0] / 32 - .5, v[1] / 32 - .5, 0, 1, 'ffffffff', v[5], v[6]]); R.draw(s, 5, 0, 4, undefined, verts(q2)); out.texel = [px(0, 0), px(1, 0), px(0, 1), px(1, 1), px(2, 0)];
  // render to texture, then sample it: orientation must hold
  const other = make(1, 32, 32); R.targets[0] = other; R.depth = null; const s2 = new DeviceState(false); s2.countFrom({ renderVersion: 900, samplerVersion: 900, vertexConstants: 900, pixelConstants: 900 }); s2.viewport = { x: 0, y: 0, width: 32, height: 32, near: 0, far: 1 }; s2.render[RS.lighting] = 0; R.clear(s2, [s2.viewport], 1, 0xff000000, 1, 0); s2.fvf = 0x44; R.draw(s2, 4, 0, 3, undefined, verts([[0, 0, 0, 1, 'ffff00ff'], [32, 0, 0, 1, 'ffff00ff'], [0, 8, 0, 1, 'ffff00ff']]));
  R.targets[0] = target; R.depth = depth; fresh(); s.textures[0] = other.texture; s.samplerVersion++; s.fvf = 0x144; R.draw(s, 5, 0, 4, undefined, verts(q)); out.rttTopMagenta = [px(2, 2), px(2, 60)];
  fresh(); s.fvf = 0x44; s.render[RS.fogEnable] = 1; s.render[RS.fogTableMode] = 3; s.render[RS.fogColor] = 0xff0000ff; const fb = v => new Uint32Array(Float32Array.of(v).buffer)[0]; s.render[RS.fogStart] = fb(0); s.render[RS.fogEnd] = fb(1); R.draw(s, 4, 0, 3, undefined, verts(cw)); out.fogPurple = px(5, 5);
  out.err = gl.getError(); return out;
}); await b.close();
const RED = '255,0,0,255', GREEN = '0,255,0,255', BLUE = '0,0,255,255', BLACK = '0,0,0,255', MAGENTA = '255,0,255,255';
const expected = {
  rhwRed: [RED, RED, BLACK, BLACK], culledCcw: BLACK, depthGreen: GREEN, litOrange: '255,128,0,255', texRGBdiscard: [RED, GREEN, BLUE, BLACK],
  texel: [RED, GREEN, BLUE, '255,255,255,64', BLACK], rttTopMagenta: [MAGENTA, BLACK], fogPurple: '128,0,128,255', err: 0,
};
let failed = 0;
for (const [name, value] of Object.entries(expected)) {
  const ok = JSON.stringify(r[name]) === JSON.stringify(value);
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(r[name])}`}`);
}
process.exit(failed ? 1 : 0);
