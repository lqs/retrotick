import type { ComMethods } from '../com-object';
import { DDERR_INVALIDPARAMS, E_NOINTERFACE, IID_IUNKNOWN } from '../ddraw/constants';
import { addressOf, type Context, type DirectDraw, type Surface } from '../ddraw/context';
import { depthFormat, type PixelFormat } from '../ddraw/pixels';
import { SIZEOF_DDPIXELFORMAT, writePixelFormat } from '../ddraw/surface-desc';
import { writeDeviceDesc } from './caps';
import {
  BLEND, COMPARE, CULL, D3DERR_NOVIEWPORTS, D3DERR_SCENE_IN_SCENE, D3DERR_SCENE_NOT_IN_SCENE, D3D_OK, FILL, FILTER_LINEAR, LIGHT_STATE, MIN_ANISOTROPIC,
  MIP_LINEAR, MIP_NONE, MIP_POINT, RENDER_STATE as RS, SHADE_GOURAUD, STAGE_STATE as TS, TEXTURE_ARG, TEXTURE_BLEND, TEXTURE_OP,
} from './constants';
import { depthOf, finishScene } from './drawing';
import { drawingMethods, type Immediate } from './drawing-methods';
import type { D3DObjects } from './objects';
import { IDENTITY, multiply, readWords, toBits, toFloat, type Matrix, type Viewport } from './vertices';

/** Stack arguments of the IDirect3DDevice3 methods */
export const DEVICE_ARGS = [
  3, 1, 1, 3, 2, 2, 2, 4, 3, 1, 1, 2, 2, 2, 3, 2, 4, 6, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 6, 8, 2, 2, 6, 8, 6, 6, 6, 3, 3, 4, 4, 2,
];

const ENUMERATION_CANCEL = 0;
const WHITE = 0xFFFFFFFF, ONE = toBits(1);
export const STAGES = 8;
const TARGET_VERSION = 4; // IDirectDrawSurface4
export const TEXTURE_FORMATS: PixelFormat[] = [
  { bpp: 16, r: 0xF800, g: 0x07E0, b: 0x001F, a: 0 },
  { bpp: 16, r: 0x7C00, g: 0x03E0, b: 0x001F, a: 0x8000 },
  { bpp: 16, r: 0x0F00, g: 0x00F0, b: 0x000F, a: 0xF000 },
  { bpp: 32, r: 0xFF0000, g: 0x00FF00, b: 0x0000FF, a: 0 },
  { bpp: 32, r: 0xFF0000, g: 0x00FF00, b: 0x0000FF, a: 0xFF000000 },
  { bpp: 8, r: 0, g: 0, b: 0, a: 0 },
];

/** Depth buffers, the best ones last; the rasterizer in software has only the first */
export const DEPTH_FORMATS: PixelFormat[] = [depthFormat(16), depthFormat(32), depthFormat(32, 8)];

export interface ViewportObject { area: Viewport | null; background: number; references: number; device: Device | null; lights: number[] }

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
  /** Changes with everything that shading depends on */
  version: number;
  immediate: Immediate | null;
}

const RENDER_DEFAULTS: [number, number][] = [
  [RS.perspective, 1], [RS.fillMode, FILL.solid], [RS.shadeMode, SHADE_GOURAUD], [RS.zWrite, 1], [RS.srcBlend, BLEND.one], [RS.destBlend, BLEND.zero],
  [RS.cullMode, CULL.counterclockwise], [RS.zFunc, COMPARE.lessEqual], [RS.alphaFunc, COMPARE.always], [RS.textureFactor, WHITE],
  [RS.magFilter, 1], [RS.minFilter, 1], [RS.textureBlend, TEXTURE_BLEND.modulate], [RS.textureAddress, 1],
  [RS.textureAddressU, 1], [RS.textureAddressV, 1], [RS.anisotropy, 1], [RS.fogEnd, ONE], [RS.fogDensity, ONE],
  [RS.stencilFail, 1], [RS.stencilZFail, 1], [RS.stencilPass, 1], [RS.stencilFunc, COMPARE.always], [RS.stencilMask, WHITE], [RS.stencilWriteMask, WHITE],
];

const stageDefaults = (stage: number): Map<number, number> => new Map([
  [TS.colorOp, stage ? TEXTURE_OP.disable : TEXTURE_OP.modulate], [TS.colorArg1, TEXTURE_ARG.texture], [TS.colorArg2, TEXTURE_ARG.current],
  [TS.alphaOp, stage ? TEXTURE_OP.disable : TEXTURE_OP.selectArg1], [TS.alphaArg1, TEXTURE_ARG.texture], [TS.alphaArg2, TEXTURE_ARG.current],
  [TS.address, 1], [TS.addressU, 1], [TS.addressV, 1], [TS.magFilter, 1], [TS.minFilter, 1], [TS.mipFilter, MIP_NONE],
  [TS.coordinates, stage], [TS.maxAnisotropy, 1],
]);

export function createDevice(owner: DirectDraw, target: Surface): Device {
  const renderStates = new Map(RENDER_DEFAULTS);
  renderStates.set(RS.zEnable, depthOf(target) ? 1 : 0);
  return {
    references: 1, owner, target, inScene: false, viewports: [], current: 0, renderStates, lightStates: new Map([[LIGHT_STATE.colorVertex, 1]]),
    stages: Array.from({ length: STAGES }, (_, i) => stageDefaults(i)), textures: new Array(STAGES).fill(0), matrices: new Map(), clipStatus: [], version: 0, immediate: null,
  };
}

/** What the filters of one texture, D3DTEXTUREFILTER, mean for a texture stage: within a level and between levels */
const OLD_FILTERS: Record<number, [number, number]> = {
  1: [1, MIP_NONE], 2: [FILTER_LINEAR, MIP_NONE], 3: [1, MIP_POINT], 4: [FILTER_LINEAR, MIP_POINT], 5: [1, MIP_LINEAR], 6: [FILTER_LINEAR, MIP_LINEAR],
};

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
    const readMatrix = (address: number): Matrix => Array.from(new Float32Array(readWords(memory, address, 16).buffer));

    const setTexture = (stage: number, address: number): number => {
      const device = get(), next = ctx.textures.get(address), previous = ctx.textures.get(device.textures[stage]);
      if (stage >= STAGES || (address && !next)) return DDERR_INVALIDPARAMS;
      if (next) next.identity.references++;
      if (previous) previous.identity.references = Math.max(0, previous.identity.references - 1);
      if (device.textures[stage] !== address) device.version++;
      device.textures[stage] = address;
      return D3D_OK;
    };

    const setRenderState = (id: number, value: number): number => {
      const device = get(), [first] = device.stages;
      if (device.renderStates.get(id) !== value) device.version++;
      device.renderStates.set(id, value);
      // Older ways to set what belongs to the first texture stage
      if (id === RS.textureHandle) return setTexture(0, value);
      if (id === RS.textureBlend) setTextureBlend(device, value, (ctx.textures.get(device.textures[0])?.format.a ?? 0) !== 0);
      if (id === RS.textureAddress) for (const state of [TS.address, TS.addressU, TS.addressV]) first.set(state, value);
      if (id === RS.textureAddressU) first.set(TS.addressU, value);
      if (id === RS.textureAddressV) first.set(TS.addressV, value);
      if (id === RS.borderColor) first.set(TS.borderColor, value);
      if (id === RS.mipLodBias) first.set(TS.mipLodBias, value);
      if (id === RS.anisotropy) first.set(TS.maxAnisotropy, value);
      if (id === RS.magFilter) first.set(TS.magFilter, value === FILTER_LINEAR ? FILTER_LINEAR : 1);
      if (id === RS.minFilter) {
        const [min, mip] = OLD_FILTERS[value] ?? OLD_FILTERS[1];
        first.set(TS.minFilter, (device.renderStates.get(RS.anisotropy) ?? 1) > 1 && min === FILTER_LINEAR ? MIN_ANISOTROPIC : min);
        first.set(TS.mipFilter, mip);
      }
      return D3D_OK;
    };

    return {
      ...drawingMethods(ctx, objects, get),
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
      3: () => { for (const i of [1, 2]) if (arg(i)) writeDeviceDesc(memory, arg(i), objects.gpu() !== null); return D3D_OK; }, // GetCaps(this, hardware, emulation)
      4: () => D3D_OK, // GetStats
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
        finishScene(ctx, objects, get());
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
        get().version++;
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
      30: () => { get().clipStatus = Array.from({ length: 8 }, (_, i) => memory.readU32(arg(1) + i * 4)); return D3D_OK; }, // SetClipStatus
      31: () => { for (let i = 0; i < 8; i++) memory.writeU32(arg(1) + i * 4, get().clipStatus[i] ?? 0); return D3D_OK; }, // GetClipStatus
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
        if (stage.get(state) !== value) get().version++;
        stage.set(state, value);
        if (state === TS.address) { stage.set(TS.addressU, value); stage.set(TS.addressV, value); }
        return D3D_OK;
      },
      41: () => store(1, 1), // ValidateDevice(this, passes)
    };
  };
}
