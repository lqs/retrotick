// Draws on DirectDraw surfaces with the renderer of Direct3D 6, in a real browser and in software, and compares the pixels.
// Needs the dev server: npm run dev; node tests/e2e-d3d6.mjs [url]
import { chromium } from 'playwright';
const url = process.argv[2] ?? 'http://localhost:5173/';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist'] });
const page = await browser.newPage();
page.on('pageerror', e => console.log(e.message));
page.on('console', m => { if (/D3D|INVALID|ERROR/.test(m.text())) console.log(m.text()); });
await page.goto(url);

const run = useGpu => page.evaluate(async useGpu => {
  const D = '/src/lib/emu/win32/d3d/', W = '/src/lib/emu/win32/ddraw/';
  const [{ createDevice }, { draw, clearDevice }, { Gpu }, { vertexLayout }, { Identity }, { newLight, newMaterial }, pixels, constants, { beforeAccess, pixelsChanged }, { Memory }] = await Promise.all([
    import(D + 'device.ts'), import(D + 'drawing.ts'), import(D + 'gpu.ts'), import(D + 'vertices.ts'), import('/src/lib/emu/win32/com-class.ts'), import(D + 'lighting.ts'),
    import(W + 'pixels.ts'), import(D + 'constants.ts'), import(W + 'context.ts'), import('/src/lib/emu/memory.ts'),
  ]);
  const { RENDER_STATE: RS, STAGE_STATE: TS, TEXTURE_OP: OP } = constants;
  const memory = new Memory(), owner = { identity: new Identity(), primary: null };
  const none = { get: () => undefined }, textures = new Map();
  const ctx = { emu: { memory }, pictures: null, paletteRevision: 0, textures, palettes: none, clippers: none, display: { present() {} } };
  let next = 0x100000;
  const surface = (width, height, format, caps) => {
    const pitch = width * (format.bpp >> 3), at = next; next += pitch * height;
    return { identity: new Identity(), owner, width, height, pitch, format, caps, isPrimary: false, ownsPixels: true, pixels: at, attached: [], palette: 0, clipper: 0, lockedArea: null, revision: 0, picture: null, container: null, dc: null };
  };
  const rgb565 = pixels.defaultFormat(16), argb = { bpp: 32, r: 0xFF0000, g: 0xFF00, b: 0xFF, a: 0xFF000000 };
  const target = surface(64, 64, rgb565, 0x2000), depth = surface(64, 64, pixels.depthFormat(16), 0x20000);
  target.attached.push(depth);
  const gpu = useGpu ? Gpu.create(ctx) : null; ctx.pictures = gpu;
  const area = { x: 0, y: 0, width: 64, height: 64, clipX: -1, clipY: 1, clipWidth: 2, clipHeight: 2, minZ: 0, maxZ: 1 };
  const light = Object.assign(newLight(), { type: 3, color: [1, .5, 0, 1], direction: [0, 0, 1], flags: 1 }), material = newMaterial();
  const objects = { gpu: () => gpu, viewports: new Map([[1, { area, lights: [1] }]]), lights: new Map([[1, light]]), materials: new Map([[1, material]]) };
  let device;
  const fresh = () => { device = createDevice(owner, target); device.current = 1; clearDevice(ctx, objects, device, [pixels.boundsOf(target)], 3, 0xFF000000, 1, 0); };
  const block = (fvf, list) => {
    const words = new Uint32Array(list.flat().length), floats = new Float32Array(words.buffer);
    list.flat().forEach((x, i) => { if (typeof x === 'string') words[i] = parseInt(x, 16) >>> 0; else floats[i] = x; });
    return { layout: vertexLayout(fvf), words, count: list.length };
  };
  const paint = (primitive, fvf, list, indices = null) => draw(ctx, objects, device, primitive, block(fvf, list), indices, 0);
  const at = (x, y, s = target) => { beforeAccess(ctx, s); return memory.readU16(s.pixels + y * s.pitch + x * 2).toString(16); };
  const out = {};

  const TL = 0x44, red = [[0, 0, .5, 1, 'ffff0000'], [32, 0, .5, 1, 'ffff0000'], [0, 32, .5, 1, 'ffff0000']];
  fresh(); paint(4, TL, red); out.screen = [at(0, 0), at(5, 5), at(40, 40), at(5, 60)];
  fresh(); paint(4, TL, [red[0], red[2], red[1]]); out.culled = at(5, 5);
  fresh(); const near = (z, color) => [[-1, 1, z, color], [1, 1, z, color], [-1, -1, z, color]];
  paint(4, 0x42, near(.2, 'ff00ff00')); paint(4, 0x42, near(.8, 'ff0000ff')); out.depth = at(10, 10);
  fresh(); device.lightStates.set(1, 1); paint(4, 0x12, near(.2, 0).map(v => [...v.slice(0, 3), 0, 0, -1])); out.lit = at(10, 10);

  const texture = surface(2, 2, argb, 0x1000); textures.set(7, texture);
  [0xFFFF0000, 0xFF00FF00, 0xFF0000FF, 0x40FFFFFF].forEach((color, i) => memory.writeU32(texture.pixels + i * 4, color)); pixelsChanged(texture);
  const quad = [[0, 0, 0, 1, 'ffffffff', 0, 0], [64, 0, 0, 1, 'ffffffff', 1, 0], [0, 64, 0, 1, 'ffffffff', 0, 1], [64, 64, 0, 1, 'ffffffff', 1, 1]], TEXTURED = 0x144;
  fresh(); device.textures[0] = 7; for (const [state, value] of [[RS.alphaTest, 1], [RS.alphaFunc, 7], [RS.alphaRef, 128]]) device.renderStates.set(state, value);
  paint(5, TEXTURED, quad); out.texture = [at(10, 10), at(50, 10), at(10, 50), at(50, 50)];
  fresh(); device.textures[0] = 7; paint(5, TEXTURED, quad.map(v => [v[0] / 32, v[1] / 32, 0, 1, 'ffffffff', v[5], v[6]])); out.texels = [at(0, 0), at(1, 0), at(0, 1), at(1, 1), at(2, 0)];
  fresh(); device.textures[0] = 7; texture.sourceKey = 0xFF00FF00; device.renderStates.set(RS.colorKey, 1); paint(5, TEXTURED, quad); out.keyed = [at(10, 10), at(50, 10), at(10, 50)];
  fresh(); paint(4, TL, red.map(v => [...v.slice(0, 4), 'ff808080'])); device.renderStates.set(RS.alphaBlend, 1); device.renderStates.set(RS.srcBlend, 9); device.renderStates.set(RS.destBlend, 3);
  device.version++; paint(4, TL, red.map(v => [...v.slice(0, 4), 'ff808080'])); out.multiplied = at(5, 5);
  // A corner behind the viewer, as ProcessVertices leaves it
  fresh(); device.renderStates.set(RS.cullMode, 1); paint(4, TL, [[16, 16, .5, 1, 'ff00ff00'], [48, 16, .5, 1, 'ff00ff00'], [32, -80, 1.5, -1, 'ff00ff00']]); out.behind = [at(32, 40), at(32, 8)];
  fresh(); paint(6, TL, [[0, 0, .5, 1, 'ffffffff'], [64, 0, .5, 1, 'ffff0000'], [64, 64, .5, 1, 'ff0000ff'], [0, 64, .5, 1, 'ffffffff']]); device.renderStates.set(RS.shadeMode, 1); device.version++;
  paint(6, TL, [[0, 0, .5, 1, 'ffffffff'], [64, 0, .5, 1, 'ffff0000'], [64, 64, .5, 1, 'ff0000ff'], [0, 64, .5, 1, 'ffffffff']]); out.flatFan = [at(50, 10), at(10, 50)];
  if (gpu) {
    fresh(); device.textures[0] = 7; texture.sourceKey = undefined; const second = surface(1, 1, argb, 0x1000); memory.writeU32(second.pixels, 0xFF00FFFF); textures.set(8, second); device.textures[1] = 8;
    device.stages[1].set(TS.colorOp, OP.modulate); paint(5, TEXTURED, quad); out.stages = [at(10, 10), at(50, 10)];
    fresh(); paint(4, TL, red); const copy = surface(64, 64, rgb565, 0), all = pixels.boundsOf(copy);
    gpu.copy(copy, all, target, all, [all], { mirrorX: true }); out.mirrored = [at(5, 5, copy), at(60, 5, copy)];
    gpu.fill(target, [{ left: 0, top: 0, right: 8, bottom: 8 }], 0x07E0); out.filled = [at(4, 4), at(12, 4)];
  }
  return out;
}, useGpu);

const RED = 'f800', GREEN = '7e0', BLUE = '1f', BLACK = '0';
const common = {
  screen: [RED, RED, BLACK, BLACK], culled: BLACK, depth: GREEN, lit: 'fc00', texture: [RED, GREEN, BLUE, BLACK], texels: [RED, GREEN, BLUE, 'ffff', BLACK],
  keyed: [RED, BLACK, BLUE], multiplied: '8410', behind: [GREEN, BLACK], flatFan: [RED, BLUE],
};
const expected = { software: common, WebGL2: { ...common, stages: [BLACK, GREEN], mirrored: [BLACK, RED], filled: [GREEN, RED] } };
let failed = 0;
for (const [name, values] of Object.entries(expected)) {
  const result = await run(name === 'WebGL2');
  for (const [test, value] of Object.entries(values)) {
    const ok = JSON.stringify(result[test]) === JSON.stringify(value);
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${test}${ok ? '' : ` ${JSON.stringify(result[test])}`}`);
  }
}
await browser.close();
process.exit(failed ? 1 : 0);
