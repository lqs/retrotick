import type { ComMethods } from '../com-object';
import { DDERR_INVALIDPARAMS, DDERR_UNSUPPORTED, DDSCAPS_ZBUFFER, E_NOINTERFACE, IID_IUNKNOWN } from '../ddraw/constants';
import { addressOf, type Context, type DirectDraw, type Surface } from '../ddraw/context';
import { boundsOf, intersect, isEmpty, type PixelFormat } from '../ddraw/pixels';
import { presentSurface } from '../ddraw/surface';
import { SIZEOF_DDPIXELFORMAT, writePixelFormat } from '../ddraw/surface-desc';
import { writeDeviceDesc } from './caps';
import {
  BLEND, CLEAR, COMPARE, CULL, D3DERR_INVALIDVERTEXTYPE, D3DERR_NOVIEWPORTS, D3DERR_SCENE_IN_SCENE, D3DERR_SCENE_NOT_IN_SCENE, D3D_OK,
  FILTER_LINEAR, LIGHT_STATE_MATERIAL, PRIMITIVE, RENDER_STATE as RS, SHADE_FLAT, SHADE_GOURAUD, STAGE_STATE as TS,
  TEXTURE_ARG, TEXTURE_BLEND, TEXTURE_OP, TRANSFORM,
} from './constants';
import type { D3DObjects } from './index';
import { Rasterizer, type Shading, type Vertex } from './rasterizer';
import { texelsOf } from './texture';
import { IDENTITY, VertexReader, multiply, toBits, toFloat, vertexLayout, type Matrix, type Viewport } from './vertices';

/** Stack arguments of the IDirect3DDevice3 methods */
export const DEVICE_ARGS = [
  3, 1, 1, 3, 2, 2, 2, 4, 3, 1, 1, 2, 2, 2, 3, 2, 4, 6, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 6, 8, 2, 2, 6, 8, 6, 6, 6, 3, 3, 4, 4, 2,
];

const ENUMERATION_CANCEL = 0;
const WHITE = 0xFFFFFFFF;
const STAGES = 8;
const TARGET_VERSION = 4; // IDirectDrawSurface4
export const TEXTURE_FORMATS: PixelFormat[] = [
  { bpp: 16, r: 0xF800, g: 0x07E0, b: 0x001F, a: 0 },
  { bpp: 16, r: 0x7C00, g: 0x03E0, b: 0x001F, a: 0x8000 },
  { bpp: 16, r: 0x0F00, g: 0x00F0, b: 0x000F, a: 0xF000 },
  { bpp: 32, r: 0xFF0000, g: 0x00FF00, b: 0x0000FF, a: 0 },
  { bpp: 32, r: 0xFF0000, g: 0x00FF00, b: 0x0000FF, a: 0xFF000000 },
  { bpp: 8, r: 0, g: 0, b: 0, a: 0 },
];

export interface Material { diffuse: number; references: number }
export interface ViewportObject { area: Viewport | null; background: number; references: number; device: Device | null }

export interface Device {
  references: number;
  owner: DirectDraw;
  target: Surface;
  inScene: boolean;
  viewports: number[];         // interface addresses
  current: number;
  renderStates: Map<number, number>;
  lightStates: Map<number, number>;
  stages: Map<number, number>[];
  textures: number[];          // interface addresses
  matrices: Map<number, Matrix>;
  clipStatus: number[];
}

const RENDER_DEFAULTS: [number, number][] = [
  [RS.perspective, 1], [RS.fillMode, 3], [RS.shadeMode, SHADE_GOURAUD], [RS.zWrite, 1], [RS.srcBlend, BLEND.one], [RS.destBlend, BLEND.zero],
  [RS.cullMode, CULL.counterclockwise], [RS.zFunc, COMPARE.lessEqual], [RS.alphaFunc, COMPARE.always], [RS.textureFactor, WHITE],
  [RS.magFilter, 1], [RS.minFilter, 1], [RS.textureBlend, TEXTURE_BLEND.modulate], [RS.textureAddress, 1],
];

const stageDefaults = (stage: number): Map<number, number> => new Map([
  [TS.colorOp, stage ? TEXTURE_OP.disable : TEXTURE_OP.modulate], [TS.colorArg1, TEXTURE_ARG.texture], [TS.colorArg2, TEXTURE_ARG.current],
  [TS.alphaOp, stage ? TEXTURE_OP.disable : TEXTURE_OP.selectArg1], [TS.alphaArg1, TEXTURE_ARG.texture], [TS.alphaArg2, TEXTURE_ARG.current],
  [TS.address, 1], [TS.addressU, 1], [TS.addressV, 1], [TS.magFilter, 1], [TS.minFilter, 1],
]);

const depthOf = (target: Surface): Surface | undefined => target.attached.find(s => s.caps & DDSCAPS_ZBUFFER);

export function createDevice(owner: DirectDraw, target: Surface): Device {
  const renderStates = new Map(RENDER_DEFAULTS);
  renderStates.set(RS.zEnable, depthOf(target) ? 1 : 0);
  return {
    references: 1, owner, target, inScene: false, viewports: [], current: 0, renderStates, lightStates: new Map(),
    stages: Array.from({ length: STAGES }, (_, i) => stageDefaults(i)), textures: new Array(STAGES).fill(0), matrices: new Map(), clipStatus: [],
  };
}

/** From model coordinates to those of the visible volume */
export function transformOf({ matrices }: Device): Matrix {
  const [world, view, projection] = [TRANSFORM.world, TRANSFORM.view, TRANSFORM.projection].map(kind => matrices.get(kind) ?? IDENTITY);
  return multiply(multiply(world, view), projection);
}

/** Clear areas of a device's target and of its depth buffer */
export function clearDevice(ctx: Context, device: Device, areas: { left: number; top: number; right: number; bottom: number }[], flags: number, color: number, depth: number): void {
  const { target } = device, buffer = depthOf(target);
  const viewport: Viewport = { ...FULL_CLIP, x: 0, y: 0, width: target.width, height: target.height };
  const shading: Shading = {
    ...PLAIN, depth: buffer && flags & CLEAR.depth ? { buffer, func: COMPARE.always, write: true } : null,
    blend: flags & CLEAR.target ? null : { source: BLEND.zero, dest: BLEND.one },
  };
  for (const area of areas) {
    const clip = intersect(area, { left: 0, top: 0, right: viewport.width, bottom: viewport.height });
    if (isEmpty(clip)) continue;
    const rasterizer = new Rasterizer(ctx.emu.memory, target, clip, shading);
    const corner = (x: number, y: number): Vertex => ({
      x, y, z: depth, rhw: 1, r: (color >> 16) & 0xFF, g: (color >> 8) & 0xFF, b: color & 0xFF, a: color >>> 24, sr: 0, sg: 0, sb: 0, fog: 255, u: 0, v: 0,
    });
    const [a, b, c, d] = [corner(clip.left, clip.top), corner(clip.right, clip.top), corner(clip.right, clip.bottom), corner(clip.left, clip.bottom)];
    rasterizer.triangle(a, b, c);
    rasterizer.triangle(a, c, d);
    changed(ctx, target);
  }
}

const FULL_CLIP = { clipX: -1, clipY: 1, clipWidth: 2, clipHeight: 2, minZ: 0, maxZ: 1 };
const PLAIN: Shading = {
  texture: null, addressU: 1, addressV: 1, borderColor: 0, linear: false, perspective: false,
  colorOp: TEXTURE_OP.disable, colorArg1: 0, colorArg2: 0, alphaOp: TEXTURE_OP.disable, alphaArg1: 0, alphaArg2: 0, factor: 0,
  flat: false, specular: false, fog: null, cull: CULL.none, alphaFunc: COMPARE.always, alphaRef: 0, blend: null, depth: null,
};

function changed(ctx: Context, target: Surface): void {
  target.revision++;
  presentSurface(ctx, target);
}

function shadingOf(ctx: Context, device: Device): Shading {
  const state = (id: number): number => device.renderStates.get(id) ?? 0;
  const stage = (id: number): number => device.stages[0].get(id) ?? 0;
  const surface = ctx.textures.get(device.textures[0]);
  const texture = surface ? texelsOf(ctx, surface, state(RS.colorKey) !== 0) : null;
  const buffer = depthOf(device.target);
  let source = state(RS.srcBlend), dest = state(RS.destBlend);
  if (source === BLEND.bothSrcAlpha) { source = BLEND.srcAlpha; dest = BLEND.invSrcAlpha; }
  if (source === BLEND.bothInvSrcAlpha) { source = BLEND.invSrcAlpha; dest = BLEND.srcAlpha; }
  const borderColor = stage(TS.borderColor);
  return {
    texture, addressU: stage(TS.addressU), addressV: stage(TS.addressV),
    borderColor: ((borderColor & 0xFF00FF00) | ((borderColor >> 16) & 0xFF) | ((borderColor & 0xFF) << 16)) >>> 0,
    linear: stage(TS.magFilter) === FILTER_LINEAR, perspective: state(RS.perspective) !== 0,
    colorOp: stage(TS.colorOp), colorArg1: stage(TS.colorArg1), colorArg2: stage(TS.colorArg2),
    alphaOp: stage(TS.alphaOp), alphaArg1: stage(TS.alphaArg1), alphaArg2: stage(TS.alphaArg2),
    factor: state(RS.textureFactor), flat: state(RS.shadeMode) === SHADE_FLAT, specular: state(RS.specular) !== 0,
    fog: state(RS.fogEnable) && !state(RS.fogTableMode) ? state(RS.fogColor) : null, cull: state(RS.cullMode),
    alphaFunc: state(RS.alphaTest) ? state(RS.alphaFunc) : COMPARE.always, alphaRef: state(RS.alphaRef) & 0xFF,
    blend: state(RS.alphaBlend) ? { source, dest } : null,
    depth: buffer && state(RS.zEnable) ? { buffer, func: state(RS.zFunc), write: state(RS.zWrite) !== 0 } : null,
  };
}

/** What a legacy texture blend mode means for the first texture stage */
function setTextureBlend(device: Device, mode: number, hasAlpha: boolean): void {
  const { texture, current } = TEXTURE_ARG;
  const { selectArg1, selectArg2, modulate, add, blendTextureAlpha } = TEXTURE_OP;
  const operations: Record<number, [number, number]> = {
    [TEXTURE_BLEND.decal]: [selectArg1, selectArg1], [TEXTURE_BLEND.copy]: [selectArg1, selectArg1],
    [TEXTURE_BLEND.modulate]: [modulate, hasAlpha ? selectArg1 : selectArg2], [TEXTURE_BLEND.modulateAlpha]: [modulate, modulate],
    [TEXTURE_BLEND.decalAlpha]: [blendTextureAlpha, selectArg2], [TEXTURE_BLEND.add]: [add, selectArg2],
  };
  const [colorOp, alphaOp] = operations[mode] ?? operations[TEXTURE_BLEND.modulate];
  for (const [id, value] of [[TS.colorOp, colorOp], [TS.alphaOp, alphaOp], [TS.colorArg1, texture], [TS.colorArg2, current], [TS.alphaArg1, texture], [TS.alphaArg2, current]]) {
    device.stages[0].set(id, value);
  }
}

export function deviceMethods(ctx: Context, objects: D3DObjects) {
  return (get: () => Device): ComMethods => {
    const { emu } = ctx, { memory } = emu;
    const arg = (index: number): number => emu.readArg(index);
    const store = (index: number, value: number): number => {
      if (!arg(index)) return DDERR_INVALIDPARAMS;
      memory.writeU32(arg(index), value);
      return D3D_OK;
    };
    const readMatrix = (address: number): Matrix => Array.from({ length: 16 }, (_, i) => toFloat(memory.readU32(address + i * 4)));

    /** Draw vertices at `addressAt(0)`, `addressAt(1)`... */
    const draw = (primitive: number, fvf: number, count: number, addressAt: (index: number) => number): number => {
      const device = get(), layout = vertexLayout(fvf);
      if (!layout) return D3DERR_INVALIDVERTEXTYPE;
      const { target } = device;
      const area = objects.viewports.get(device.current)?.area;
      if (!layout.transformed && !area) return D3DERR_NOVIEWPORTS;
      const viewport = area ?? { ...FULL_CLIP, x: 0, y: 0, width: target.width, height: target.height };
      const clip = intersect(boundsOf(target), {
        left: viewport.x, top: viewport.y, right: viewport.x + viewport.width, bottom: viewport.y + viewport.height,
      });
      if (isEmpty(clip)) return D3D_OK;

      const material = layout.normal ? objects.materials.get(device.lightStates.get(LIGHT_STATE_MATERIAL) ?? 0)?.diffuse : undefined;
      const matrix = layout.transformed ? IDENTITY : transformOf(device);
      const reader = new VertexReader(memory, layout, matrix, viewport, material ?? WHITE);
      const vertices = Array.from({ length: count }, (_, i) => reader.read(addressAt(i)));
      const rasterizer = new Rasterizer(memory, target, clip, shadingOf(ctx, device));

      const line = (a: number, b: number): void => {
        const [from, to] = reader.toScreen([vertices[a], vertices[b]]);
        if (from && to) rasterizer.line(from, to);
      };
      const triangle = (a: number, b: number, c: number): void => {
        const points = reader.toScreen([vertices[a], vertices[b], vertices[c]]);
        for (let i = 2; i < points.length; i++) rasterizer.triangle(points[0], points[i - 1], points[i]);
      };
      switch (primitive) {
        case PRIMITIVE.points: for (let i = 0; i < count; i++) line(i, i); break;
        case PRIMITIVE.lines: for (let i = 0; i + 1 < count; i += 2) line(i, i + 1); break;
        case PRIMITIVE.lineStrip: for (let i = 0; i + 1 < count; i++) line(i, i + 1); break;
        case PRIMITIVE.triangles: for (let i = 0; i + 2 < count; i += 3) triangle(i, i + 1, i + 2); break;
        case PRIMITIVE.strip: for (let i = 0; i + 2 < count; i++) if (i & 1) triangle(i, i + 2, i + 1); else triangle(i, i + 1, i + 2); break;
        case PRIMITIVE.fan: for (let i = 1; i + 1 < count; i++) triangle(0, i, i + 1); break;
        default: return DDERR_INVALIDPARAMS;
      }
      changed(ctx, target);
      return D3D_OK;
    };
    const indexed = (address: number) => (i: number): number => memory.readU16(address + i * 2);
    const strideOf = (fvf: number): number => vertexLayout(fvf)?.stride ?? 0;

    const setTexture = (stage: number, address: number): number => {
      const device = get(), next = ctx.textures.get(address), previous = ctx.textures.get(device.textures[stage]);
      if (stage >= STAGES || (address && !next)) return DDERR_INVALIDPARAMS;
      if (next) next.identity.references++;
      if (previous) previous.identity.references = Math.max(0, previous.identity.references - 1);
      device.textures[stage] = address;
      return D3D_OK;
    };

    const setRenderState = (id: number, value: number): number => {
      const device = get(), [first] = device.stages;
      device.renderStates.set(id, value);
      // Older ways to set what belongs to the first texture stage
      if (id === RS.textureHandle) return setTexture(0, value);
      if (id === RS.textureBlend) setTextureBlend(device, value, (ctx.textures.get(device.textures[0])?.format.a ?? 0) !== 0);
      if (id === RS.textureAddress) for (const state of [TS.address, TS.addressU, TS.addressV]) first.set(state, value);
      if (id === RS.magFilter) first.set(TS.magFilter, value);
      if (id === RS.minFilter) first.set(TS.minFilter, value);
      return D3D_OK;
    };

    const methods: ComMethods = {};
    // Immediate vertices, strided data and vertex buffers
    for (let i = 0; i < DEVICE_ARGS.length; i++) methods[i] = () => DDERR_UNSUPPORTED;
    return {
      ...methods,
      0: () => { // QueryInterface(this, iid, out)
        const known = memory.readU32(arg(1)) === IID_IUNKNOWN || objects.isDeviceId(memory.readU32(arg(1)));
        if (known) get().references++;
        store(2, known ? arg(0) : 0);
        return known ? D3D_OK : E_NOINTERFACE;
      },
      1: () => ++get().references,
      2: () => {
        const device = get();
        if (!device.references) return 0;
        if (--device.references === 0) for (let i = 0; i < STAGES; i++) setTexture(i, 0);
        return device.references;
      },
      3: () => { for (const i of [1, 2]) if (arg(i)) writeDeviceDesc(memory, arg(i)); return D3D_OK; }, // GetCaps(this, hardware, emulation)
      5: () => { // AddViewport(this, viewport)
        const viewport = objects.viewports.get(arg(1));
        if (!viewport) return DDERR_INVALIDPARAMS;
        viewport.references++;
        viewport.device = get();
        get().viewports.push(arg(1));
        return D3D_OK;
      },
      6: () => { // DeleteViewport(this, viewport)
        const { viewports } = get(), index = viewports.indexOf(arg(1)), viewport = objects.viewports.get(arg(1));
        if (index < 0 || !viewport) return DDERR_INVALIDPARAMS;
        viewports.splice(index, 1);
        viewport.references--;
        viewport.device = null;
        if (get().current === arg(1)) get().current = 0;
        return D3D_OK;
      },
      7: () => { // NextViewport(this, viewport, out, flags): next, first or last
        const { viewports } = get(), flags = arg(3);
        const found = flags === 2 ? viewports[0] : flags === 4 ? viewports[viewports.length - 1] : viewports[viewports.indexOf(arg(1)) + 1];
        return store(2, found ?? 0);
      },
      8: () => { // EnumTextureFormats(this, callback, context)
        const callback = arg(1), context = arg(2);
        if (!callback) return DDERR_INVALIDPARAMS;
        const address = emu.allocHeap(SIZEOF_DDPIXELFORMAT);
        for (const format of TEXTURE_FORMATS) {
          writePixelFormat(memory, address, format);
          if (emu.callCallback(callback, [address, context]) === ENUMERATION_CANCEL) break;
        }
        return D3D_OK;
      },
      9: () => { // BeginScene(this)
        if (get().inScene) return D3DERR_SCENE_IN_SCENE;
        get().inScene = true;
        return D3D_OK;
      },
      10: () => { // EndScene(this)
        if (!get().inScene) return D3DERR_SCENE_NOT_IN_SCENE;
        get().inScene = false;
        return D3D_OK;
      },
      11: () => { // GetDirect3D(this, out)
        get().owner.identity.references++;
        return store(1, objects.direct3dOf(get().owner));
      },
      12: () => { // SetCurrentViewport(this, viewport)
        if (!get().viewports.includes(arg(1))) return DDERR_INVALIDPARAMS;
        get().current = arg(1);
        return D3D_OK;
      },
      13: () => { // GetCurrentViewport(this, out)
        const viewport = objects.viewports.get(get().current);
        if (!viewport) return D3DERR_NOVIEWPORTS;
        viewport.references++;
        return store(1, get().current);
      },
      14: () => { // SetRenderTarget(this, surface, flags)
        const surface = ctx.surfaces.get(arg(1))?.object;
        if (!surface) return DDERR_INVALIDPARAMS;
        surface.identity.references++;
        get().target.identity.references--;
        get().target = surface;
        return D3D_OK;
      },
      15: () => { // GetRenderTarget(this, out)
        const { target } = get();
        target.identity.references++;
        return store(1, addressOf(ctx.surfaces, target, TARGET_VERSION));
      },
      21: () => store(2, get().renderStates.get(arg(1)) ?? 0), // GetRenderState(this, state, out)
      22: () => setRenderState(arg(1), arg(2)),
      23: () => store(2, get().lightStates.get(arg(1)) ?? 0), // GetLightState(this, state, out)
      24: () => { get().lightStates.set(arg(1), arg(2)); return D3D_OK; },
      25: () => { get().matrices.set(arg(1), readMatrix(arg(2))); return D3D_OK; }, // SetTransform(this, kind, matrix)
      26: () => { (get().matrices.get(arg(1)) ?? IDENTITY).forEach((value, i) => memory.writeU32(arg(2) + i * 4, toBits(value))); return D3D_OK; },
      27: () => { get().matrices.set(arg(1), multiply(readMatrix(arg(2)), get().matrices.get(arg(1)) ?? IDENTITY)); return D3D_OK; }, // MultiplyTransform
      28: () => { // DrawPrimitive(this, primitive, format, vertices, count, flags)
        const fvf = arg(2), vertices = arg(3), stride = strideOf(fvf);
        return draw(arg(1), fvf, arg(4), i => vertices + i * stride);
      },
      29: () => { // DrawIndexedPrimitive(this, primitive, format, vertices, count, indices, indexCount, flags)
        const fvf = arg(2), vertices = arg(3), stride = strideOf(fvf), index = indexed(arg(5));
        return draw(arg(1), fvf, arg(6), i => vertices + index(i) * stride);
      },
      30: () => { get().clipStatus = Array.from({ length: 8 }, (_, i) => memory.readU32(arg(1) + i * 4)); return D3D_OK; }, // SetClipStatus
      31: () => { for (let i = 0; i < 8; i++) memory.writeU32(arg(1) + i * 4, get().clipStatus[i] ?? 0); return D3D_OK; }, // GetClipStatus
      34: () => { // DrawPrimitiveVB(this, primitive, buffer, start, count, flags)
        const buffer = objects.vertexBuffers.get(arg(2)), start = arg(3);
        if (!buffer) return DDERR_INVALIDPARAMS;
        const stride = strideOf(buffer.fvf);
        return draw(arg(1), buffer.fvf, arg(4), i => buffer.address + (start + i) * stride);
      },
      35: () => { // DrawIndexedPrimitiveVB(this, primitive, buffer, indices, count, flags)
        const buffer = objects.vertexBuffers.get(arg(2)), index = indexed(arg(3));
        if (!buffer) return DDERR_INVALIDPARAMS;
        const stride = strideOf(buffer.fvf);
        return draw(arg(1), buffer.fvf, arg(4), i => buffer.address + index(i) * stride);
      },
      37: () => { // GetTexture(this, stage, out)
        const address = get().textures[arg(1)] ?? 0, texture = ctx.textures.get(address);
        if (texture) texture.identity.references++;
        return store(2, address);
      },
      38: () => setTexture(arg(1), arg(2)),
      39: () => (arg(1) < STAGES ? store(3, get().stages[arg(1)].get(arg(2)) ?? 0) : DDERR_INVALIDPARAMS), // GetTextureStageState(this, stage, state, out)
      40: () => { // SetTextureStageState(this, stage, state, value)
        const stage = get().stages[arg(1)], state = arg(2), value = arg(3);
        if (!stage) return DDERR_INVALIDPARAMS;
        stage.set(state, value);
        if (state === TS.address) { stage.set(TS.addressU, value); stage.set(TS.addressV, value); }
        return D3D_OK;
      },
      41: () => store(1, 1), // ValidateDevice(this, passes)
    };
  };
}
