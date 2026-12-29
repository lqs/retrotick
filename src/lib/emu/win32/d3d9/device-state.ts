import { RS, SAMP, TS, TSS } from './constants';
import type { Counted, GpuBuffer, Texture } from './resources';
import type { ParsedShader } from './shader-parse';
import type { VertexLayout } from './vertex-format';

export const SAMPLERS = 16, STAGES = 8, STREAMS = 16;
export const VERTEX_CONSTANTS = 256, PIXEL_CONSTANTS = 224, INT_CONSTANTS = 16;
const RENDER_STATES = 210, SAMPLER_STATES = 14, STAGE_STATES = 33, LIGHTS = 64, TRANSFORMS = 512;
const MATRIX_FLOATS = 16;
export const SIZEOF_MATERIAL = 68, SIZEOF_LIGHT = 104;

export interface Shader extends Counted { id: number; parsed: ParsedShader; tokens: Uint8Array }
export interface Stream { buffer: GpuBuffer | null; offset: number; stride: number }
export interface Light { bytes: Uint8Array; enabled: boolean }
export interface Rectangle { x: number; y: number; width: number; height: number }

/** Parts of the state that state blocks can hold */
export const Kind = {
  render: 0, sampler: 1, stage: 2, texture: 3, stream: 4, indices: 5, layout: 6, fvf: 7, vertexShader: 8, pixelShader: 9, viewport: 10,
  scissor: 11, material: 12, light: 13, transform: 14, vertexFloats: 15, vertexInts: 16, vertexBools: 17, pixelFloats: 18, pixelInts: 19, pixelBools: 20,
} as const;

const KIND_SHIFT = 12;
const floatBits = (value: number): number => new Uint32Array(Float32Array.of(value).buffer)[0];
export const bitsToFloat = (bits: number): number => new Float32Array(Uint32Array.of(bits).buffer)[0];
const identity = (): Float32Array => Float32Array.from({ length: MATRIX_FLOATS }, (_, i) => (i % 5 === 0 ? 1 : 0));

const WHITE = 0xFFFFFFFF, ONE = floatBits(1), ALWAYS = 8, KEEP = 1;
const RENDER_DEFAULTS: [state: number, value: number][] = [
  [RS.fillMode, 3], [RS.shadeMode, 2], [RS.zWriteEnable, 1], [RS.srcBlend, 2], [RS.destBlend, 1], [RS.cullMode, 3], [RS.zFunc, 4],
  [RS.alphaFunc, ALWAYS], [RS.fogEnd, ONE], [RS.fogDensity, ONE], [RS.stencilFail, KEEP], [RS.stencilZFail, KEEP], [RS.stencilPass, KEEP],
  [RS.stencilFunc, ALWAYS], [RS.stencilMask, WHITE], [RS.stencilWriteMask, WHITE], [RS.textureFactor, WHITE], [RS.clipping, 1], [RS.lighting, 1],
  [RS.colorVertex, 1], [RS.localViewer, 1], [RS.diffuseMaterialSource, 1], [RS.specularMaterialSource, 2], [RS.pointSize, ONE], [RS.pointSizeMin, ONE],
  [RS.pointScaleA, ONE], [RS.multisampleAntialias, 1], [RS.multisampleMask, WHITE], [RS.pointSizeMax, floatBits(64)], [RS.colorWriteEnable, 15],
  [RS.blendOp, 1], [RS.ccwStencilFail, KEEP], [RS.ccwStencilZFail, KEEP], [RS.ccwStencilPass, KEEP], [RS.ccwStencilFunc, ALWAYS],
  [RS.colorWriteEnable1, 15], [RS.colorWriteEnable1 + 1, 15], [RS.colorWriteEnable1 + 2, 15], [RS.blendFactor, WHITE],
  [RS.srcBlendAlpha, 2], [RS.destBlendAlpha, 1], [RS.blendOpAlpha, 1],
];
const SAMPLER_DEFAULTS: [state: number, value: number][] = [[SAMP.addressU, 1], [SAMP.addressV, 1], [SAMP.addressW, 1], [SAMP.magFilter, 1], [SAMP.minFilter, 1], [SAMP.maxAnisotropy, 1]];

export class DeviceState {
  readonly render = new Uint32Array(RENDER_STATES);
  readonly samplers = new Uint32Array(SAMPLERS * SAMPLER_STATES);
  readonly stages = new Uint32Array(STAGES * STAGE_STATES);
  readonly textures: (Texture | null)[] = new Array(SAMPLERS).fill(null);
  readonly streams: Stream[] = Array.from({ length: STREAMS }, () => ({ buffer: null, offset: 0, stride: 0 }));
  readonly lights: (Light | undefined)[] = [];
  readonly transforms = new Map<number, Float32Array>();
  readonly vertexFloats = new Float32Array(VERTEX_CONSTANTS * 4);
  readonly vertexInts = new Int32Array(INT_CONSTANTS * 4);
  readonly vertexBools = new Int32Array(INT_CONSTANTS);
  readonly pixelFloats = new Float32Array(PIXEL_CONSTANTS * 4);
  readonly pixelInts = new Int32Array(INT_CONSTANTS * 4);
  readonly pixelBools = new Int32Array(INT_CONSTANTS);
  indices: GpuBuffer | null = null;
  layout: VertexLayout | null = null;
  fvf = 0;
  vertexShader: Shader | null = null;
  pixelShader: Shader | null = null;
  viewport = { x: 0, y: 0, width: 1, height: 1, near: 0, far: 1 };
  scissor: Rectangle = { x: 0, y: 0, width: 1, height: 1 };
  material: Uint8Array = new Uint8Array(SIZEOF_MATERIAL);

  /** Counts changes, by which others tell whether what they made of the state is still valid */
  renderVersion = 1; samplerVersion = 1; vertexConstants = 1; pixelConstants = 1;

  constructor(hasDepth: boolean) {
    for (const [state, value] of RENDER_DEFAULTS) this.render[state] = value;
    this.render[RS.zEnable] = hasDepth ? 1 : 0;
    for (let i = 0; i < SAMPLERS; i++) for (const [state, value] of SAMPLER_DEFAULTS) this.samplers[i * SAMPLER_STATES + state] = value;
    for (let i = 0; i < STAGES; i++) {
      const set = (state: number, value: number): void => { this.stages[i * STAGE_STATES + state] = value; };
      set(TSS.colorOp, i ? 1 : 4); set(TSS.colorArg1, 2); set(TSS.colorArg2, 1); set(TSS.alphaOp, i ? 1 : 2); set(TSS.alphaArg1, 2); set(TSS.alphaArg2, 1);
      set(TSS.texCoordIndex, i); set(TSS.colorArg0, 1); set(TSS.alphaArg0, 1); set(TSS.resultArg, 1);
    }
  }

  /** Follow a former state, so that nothing made of that one counts as valid */
  countFrom(before: DeviceState): void {
    this.renderVersion = before.renderVersion + 1;
    this.samplerVersion = before.samplerVersion + 1;
    this.vertexConstants = before.vertexConstants + 1;
    this.pixelConstants = before.pixelConstants + 1;
  }

  sampler(index: number, state: number): number { return this.samplers[index * SAMPLER_STATES + state]; }
  stage(index: number, state: number): number { return this.stages[index * STAGE_STATES + state]; }
  transform(index: number): Float32Array {
    let matrix = this.transforms.get(index);
    if (!matrix) this.transforms.set(index, matrix = identity());
    return matrix;
  }

  private constants(kind: number): [Float32Array | Int32Array, components: number] | null {
    switch (kind) {
      case Kind.vertexFloats: return [this.vertexFloats, 4];
      case Kind.vertexInts: return [this.vertexInts, 4];
      case Kind.vertexBools: return [this.vertexBools, 1];
      case Kind.pixelFloats: return [this.pixelFloats, 4];
      case Kind.pixelInts: return [this.pixelInts, 4];
      case Kind.pixelBools: return [this.pixelBools, 1];
    }
    return null;
  }

  read(kind: number, index: number): unknown {
    const constants = this.constants(kind);
    if (constants) return constants[0].slice(index * constants[1], (index + 1) * constants[1]);
    switch (kind) {
      case Kind.render: return this.render[index];
      case Kind.sampler: return this.samplers[index];
      case Kind.stage: return this.stages[index];
      case Kind.texture: return this.textures[index];
      case Kind.stream: return this.streams[index];
      case Kind.indices: return this.indices;
      case Kind.layout: return this.layout;
      case Kind.fvf: return this.fvf;
      case Kind.vertexShader: return this.vertexShader;
      case Kind.pixelShader: return this.pixelShader;
      case Kind.viewport: return this.viewport;
      case Kind.scissor: return this.scissor;
      case Kind.material: return this.material;
      case Kind.light: return this.lights[index];
      case Kind.transform: return this.transform(index).slice();
    }
    return undefined;
  }

  write(kind: number, index: number, value: unknown): void {
    const constants = this.constants(kind);
    if (constants) {
      constants[0].set(value as Float32Array, index * constants[1]);
      if (kind <= Kind.vertexBools) this.vertexConstants++; else this.pixelConstants++;
      return;
    }
    switch (kind) {
      case Kind.render: this.render[index] = value as number; this.renderVersion++; break;
      case Kind.sampler: this.samplers[index] = value as number; this.samplerVersion++; break;
      case Kind.stage: this.stages[index] = value as number; break;
      case Kind.texture: this.textures[index] = value as Texture | null; this.samplerVersion++; break;
      case Kind.stream: this.streams[index] = value as Stream; break;
      case Kind.indices: this.indices = value as GpuBuffer | null; break;
      case Kind.layout: this.layout = value as VertexLayout | null; break;
      case Kind.fvf: this.fvf = value as number; break;
      case Kind.vertexShader: this.vertexShader = value as Shader | null; break;
      case Kind.pixelShader: this.pixelShader = value as Shader | null; break;
      case Kind.viewport: this.viewport = value as DeviceState['viewport']; this.renderVersion++; break;
      case Kind.scissor: this.scissor = value as Rectangle; this.renderVersion++; break;
      case Kind.material: this.material = value as Uint8Array; break;
      case Kind.light: this.lights[index] = value as Light | undefined; break;
      case Kind.transform: this.transforms.set(index, value as Float32Array); break;
    }
  }
}

export const samplerSlot = (index: number, state: number): number => index * SAMPLER_STATES + state;
export const stageSlot = (index: number, state: number): number => index * STAGE_STATES + state;
export const isSamplerState = (state: number): boolean => state > 0 && state < SAMPLER_STATES;
export const isStageState = (state: number): boolean => state > 0 && state < STAGE_STATES;
export const isRenderState = (state: number): boolean => state < RENDER_STATES;

/** Values of a part of the state, to be set all at once */
export class StateBlock implements Counted {
  holds = 0;
  address = 0;
  references = 1;
  private readonly values = new Map<number, unknown>();

  record(kind: number, index: number, value: unknown): void { this.values.set((kind << KIND_SHIFT) | index, value); }

  capture(state: DeviceState): void {
    for (const key of this.values.keys()) this.values.set(key, state.read(key >> KIND_SHIFT, key & ((1 << KIND_SHIFT) - 1)));
  }

  apply(write: (kind: number, index: number, value: unknown) => void): void {
    for (const [key, value] of this.values) write(key >> KIND_SHIFT, key & ((1 << KIND_SHIFT) - 1), value);
  }
}

/** D3DSTATEBLOCKTYPE */
export const BlockType = { all: 1, pixel: 2, vertex: 3 } as const;

const VERTEX_RENDER_STATES = new Set<number>([
  RS.cullMode, RS.fogEnable, RS.fogColor, RS.fogTableMode, RS.fogStart, RS.fogEnd, RS.fogDensity, 48, RS.clipping, RS.lighting, RS.ambient,
  RS.fogVertexMode, RS.colorVertex, RS.localViewer, RS.normalizeNormals, RS.diffuseMaterialSource, RS.specularMaterialSource,
  RS.ambientMaterialSource, RS.emissiveMaterialSource, 151, 152, RS.pointSize, RS.pointSizeMin, 156, 157, 158, 159, 160, RS.multisampleAntialias,
  RS.multisampleMask, 163, RS.pointSizeMax, 167, 170, RS.shadeMode, RS.specularEnable, 172, 173,
]);
const PIXEL_KINDS: Record<number, number> = {
  [Kind.sampler]: SAMPLERS * SAMPLER_STATES, [Kind.stage]: STAGES * STAGE_STATES, [Kind.pixelShader]: 1,
  [Kind.pixelFloats]: PIXEL_CONSTANTS, [Kind.pixelInts]: INT_CONSTANTS, [Kind.pixelBools]: INT_CONSTANTS,
};
const VERTEX_KINDS: Record<number, number> = {
  [Kind.vertexShader]: 1, [Kind.layout]: 1, [Kind.fvf]: 1, [Kind.vertexFloats]: VERTEX_CONSTANTS, [Kind.vertexInts]: INT_CONSTANTS,
  [Kind.vertexBools]: INT_CONSTANTS, [Kind.light]: LIGHTS,
};
const OTHER_KINDS: Record<number, number> = {
  [Kind.texture]: SAMPLERS, [Kind.stream]: STREAMS, [Kind.indices]: 1, [Kind.viewport]: 1, [Kind.scissor]: 1, [Kind.material]: 1, [Kind.transform]: 0,
};

export function createBlock(state: DeviceState, type: number): StateBlock {
  const block = new StateBlock();
  const kinds = { ...(type !== BlockType.vertex ? PIXEL_KINDS : {}), ...(type !== BlockType.pixel ? VERTEX_KINDS : {}), ...(type === BlockType.all ? OTHER_KINDS : {}) };
  for (const [kind, count] of Object.entries(kinds)) for (let i = 0; i < count; i++) block.record(Number(kind), i, undefined);
  for (let i = 0; i < RENDER_STATES; i++) {
    if (type === BlockType.all || VERTEX_RENDER_STATES.has(i) === (type === BlockType.vertex)) block.record(Kind.render, i, 0);
  }
  if (type === BlockType.all) {
    for (const index of [TS.view, TS.projection, TS.world, ...state.transforms.keys()]) if (index < TRANSFORMS) block.record(Kind.transform, index, null);
  }
  block.capture(state);
  return block;
}
