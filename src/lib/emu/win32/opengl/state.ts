/** What belongs to one rendering context (HGLRC). The picture belongs to the window it draws on */
import * as GL from './constants';
import { mat4Identity } from './matrix';
import type { GLObjects } from './objects';

export interface Light {
  ambient: number[]; diffuse: number[]; specular: number[];
  /** In eye coordinates */
  position: number[]; spotDirection: number[];
  spotExponent: number; spotCutoff: number;
  /** Constant, linear and quadratic */
  attenuation: number[];
}
export interface Material { ambient: number[]; diffuse: number[]; specular: number[]; emission: number[]; shininess: number; indexes: number[] }
export interface TexGen { mode: number; object: number[]; eye: number[] }
export interface TextureUnit {
  /** Names of the textures, by target */
  bound: Record<number, number>;
  enabled: Record<number, boolean>;
  envMode: number; envColor: number[];
  combineRgb: number; combineAlpha: number; sourceRgb: number[]; sourceAlpha: number[]; operandRgb: number[]; operandAlpha: number[]; rgbScale: number; alphaScale: number;
  /** For S, T, R and Q */
  gen: TexGen[]; genEnabled: boolean[];
}
export interface RasterPosition { valid: boolean; window: number[]; color: number[]; texCoord: number[]; distance: number }
export interface PixelStore { swapBytes: boolean; lsbFirst: boolean; rowLength: number; skipRows: number; skipPixels: number; alignment: number }
export interface ClientArray { enabled: boolean; size: number; type: number; stride: number; pointer: number }

const MATRIX_STACK_DEPTH = 32;
export class MatrixStack {
  items = [mat4Identity()];
  get top(): Float32Array { return this.items[this.items.length - 1]; }
  set top(m: Float32Array) { this.items[this.items.length - 1] = m; }
  push(): boolean { return this.items.length < MATRIX_STACK_DEPTH && !!this.items.push(this.top); }
  pop(): boolean { return this.items.length > 1 && !!this.items.pop(); }
}

const light = (i: number): Light => ({
  ambient: [0, 0, 0, 1], diffuse: i ? [0, 0, 0, 1] : [1, 1, 1, 1], specular: i ? [0, 0, 0, 1] : [1, 1, 1, 1],
  position: [0, 0, 1, 0], spotDirection: [0, 0, -1], spotExponent: 0, spotCutoff: 180, attenuation: [1, 0, 0],
});
const material = (): Material => ({ ambient: [0.2, 0.2, 0.2, 1], diffuse: [0.8, 0.8, 0.8, 1], specular: [0, 0, 0, 1], emission: [0, 0, 0, 1], shininess: 0, indexes: [0, 1, 1] });
const unit = (): TextureUnit => ({
  bound: { [GL.TEXTURE_1D]: 0, [GL.TEXTURE_2D]: 0 }, enabled: { [GL.TEXTURE_1D]: false, [GL.TEXTURE_2D]: false },
  envMode: GL.MODULATE, envColor: [0, 0, 0, 0], combineRgb: GL.MODULATE, combineAlpha: GL.MODULATE,
  sourceRgb: [GL.TEXTURE, GL.PREVIOUS, GL.CONSTANT], sourceAlpha: [GL.TEXTURE, GL.PREVIOUS, GL.CONSTANT],
  operandRgb: [GL.SRC_COLOR, GL.SRC_COLOR, GL.SRC_ALPHA], operandAlpha: [GL.SRC_ALPHA, GL.SRC_ALPHA, GL.SRC_ALPHA], rgbScale: 1, alphaScale: 1,
  gen: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]].map(plane => ({ mode: GL.EYE_LINEAR, object: plane, eye: [...plane] })),
  genEnabled: [false, false, false, false],
});
const times = <T>(count: number, make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i));
const array = (size: number): ClientArray => ({ enabled: false, size, type: GL.FLOAT, stride: 0, pointer: 0 });
const pixelStore = (): PixelStore => ({ swapBytes: false, lsbFirst: false, rowLength: 0, skipRows: 0, skipPixels: 0, alignment: 4 });

/** The attributes that glPushAttrib saves, in the groups it knows */
const attributes = () => ({
  current: {
    color: [1, 1, 1, 1], normal: [0, 0, 1], texCoord: times(GL.TEXTURE_UNITS, () => [0, 0, 0, 1]), index: 1, edgeFlag: true,
    raster: { valid: true, window: [0, 0, 0, 1], color: [1, 1, 1, 1], texCoord: [0, 0, 0, 1], distance: 0 } as RasterPosition,
  },
  point: { size: 1 },
  line: { width: 1, factor: 1, pattern: 0xFFFF },
  polygon: { cullMode: GL.BACK, frontFace: GL.CCW, frontMode: GL.FILL, backMode: GL.FILL, offsetFactor: 0, offsetUnits: 0 },
  polygonStipple: { rows: times(32, () => 0xFFFFFFFF) },
  pixelMode: {
    mapColor: false, mapStencil: false, indexShift: 0, indexOffset: 0, scale: [1, 1, 1, 1], bias: [0, 0, 0, 0], depthScale: 1, depthBias: 0,
    zoomX: 1, zoomY: 1, readBuffer: GL.BACK,
  },
  lighting: {
    lights: times(GL.LIGHTS, light), front: material(), back: material(), ambient: [0.2, 0.2, 0.2, 1], localViewer: false, twoSide: false,
    shadeModel: GL.SMOOTH, colorFace: GL.FRONT_AND_BACK, colorMode: GL.AMBIENT_AND_DIFFUSE,
  },
  fog: { mode: GL.EXP, density: 1, start: 0, end: 1, color: [0, 0, 0, 0], index: 0 },
  depth: { func: GL.LESS, mask: true, clear: 1 },
  accum: { clear: [0, 0, 0, 0] },
  stencil: { func: GL.ALWAYS, ref: 0, valueMask: 0xFFFFFFFF, fail: GL.KEEP, depthFail: GL.KEEP, pass: GL.KEEP, writeMask: 0xFFFFFFFF, clear: 0 },
  viewport: { x: 0, y: 0, width: 0, height: 0, near: 0, far: 1 },
  transform: { matrixMode: GL.MODELVIEW as number, clipPlanes: times(GL.CLIP_PLANES, () => [0, 0, 0, 0]) },
  colorBuffer: {
    source: GL.ONE, destination: GL.ZERO, equation: GL.FUNC_ADD, blendColor: [0, 0, 0, 0], alphaFunc: GL.ALWAYS, alphaRef: 0, logicOp: 0x1503,
    drawBuffer: GL.BACK, mask: [true, true, true, true], clear: [0, 0, 0, 0], indexMask: 0xFFFFFFFF, clearIndex: 0,
  },
  hint: { hints: {} as Record<number, number> },
  grid: { one: [1, 0, 1], two: [1, 0, 1, 1, 0, 1] },
  list: { base: 0 },
  texture: { active: 0, units: times(GL.TEXTURE_UNITS, unit) },
  scissor: { x: 0, y: 0, width: 0, height: 0 },
});
export type Attributes = ReturnType<typeof attributes>;

const range = (from: number, count: number): number[] => times(count, i => from + i);
/** What each bit of glPushAttrib stands for: groups, and capabilities of glEnable */
const GROUPS: [number, (keyof Attributes)[], number[]][] = [
  [0x1, ['current'], []], [0x2, ['point'], [GL.POINT_SMOOTH]], [0x4, ['line'], [GL.LINE_SMOOTH, GL.LINE_STIPPLE]],
  [0x8, ['polygon'], [GL.CULL_FACE, GL.POLYGON_SMOOTH, GL.POLYGON_STIPPLE, GL.POLYGON_OFFSET_POINT, GL.POLYGON_OFFSET_LINE, GL.POLYGON_OFFSET_FILL]],
  [0x10, ['polygonStipple'], []], [0x20, ['pixelMode'], []], [0x40, ['lighting'], [GL.LIGHTING, GL.COLOR_MATERIAL, ...range(GL.LIGHT0, GL.LIGHTS)]],
  [0x80, ['fog'], [GL.FOG]], [0x100, ['depth'], [GL.DEPTH_TEST]], [0x200, ['accum'], []], [0x400, ['stencil'], [GL.STENCIL_TEST]], [0x800, ['viewport'], []],
  [0x1000, ['transform'], [GL.NORMALIZE, GL.RESCALE_NORMAL, ...range(GL.CLIP_PLANE0, GL.CLIP_PLANES)]],
  [0x4000, ['colorBuffer'], [GL.ALPHA_TEST, GL.BLEND, GL.DITHER, GL.INDEX_LOGIC_OP, GL.COLOR_LOGIC_OP]], [0x8000, ['hint'], []],
  [0x10000, ['grid'], [GL.AUTO_NORMAL, ...range(GL.MAP1_COLOR_4, 9), ...range(GL.MAP2_COLOR_4, 9)]], [0x20000, ['list'], []], [0x40000, ['texture'], []],
  [0x80000, ['scissor'], [GL.SCISSOR_TEST]],
];
const ENABLE_BIT = 0x2000;
const ATTRIB_STACK_DEPTH = 16;

function copy<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copy) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)])) as T;
}

interface Saved {
  groups: Partial<Attributes>;
  caps: [number, boolean][];
  /** Of GL_ENABLE_BIT: what the texture units have enabled */
  units: { enabled: Record<number, boolean>; genEnabled: boolean[] }[] | null;
}

export class GLState {
  attributes: Attributes = attributes();
  /** Capabilities that are enabled, apart from those of texture units */
  caps = new Set<number>([GL.DITHER]);
  saved: Saved[] = [];

  modelview = new MatrixStack();
  projection = new MatrixStack();
  textureMatrices = times(GL.TEXTURE_UNITS, () => new MatrixStack());

  pack = pixelStore();
  unpack = pixelStore();
  pixelMaps = new Map<number, number[]>();
  arrays = { vertex: array(4), normal: array(3), color: array(4), index: array(1), edgeFlag: array(1), texCoord: times(GL.TEXTURE_UNITS, () => array(4)) };
  clientUnit = 0;
  savedClient: { pack?: PixelStore; unpack?: PixelStore; arrays?: GLState['arrays'] }[] = [];

  renderMode: number = GL.RENDER;
  names: number[] = [];
  error: number = GL.NO_ERROR;

  constructor(public objects: GLObjects) {}

  get matrices(): MatrixStack {
    const { matrixMode } = this.attributes.transform;
    return matrixMode === GL.PROJECTION ? this.projection : matrixMode === GL.TEXTURE ? this.textureMatrices[this.attributes.texture.active] : this.modelview;
  }

  private save(mask: number): Saved {
    const groups: Record<string, unknown> = {}, caps: [number, boolean][] = [];
    for (const [bit, names, flags] of GROUPS) {
      if (mask & bit) for (const name of names) groups[name] = copy(this.attributes[name]);
      if (mask & (bit | ENABLE_BIT)) for (const flag of flags) caps.push([flag, this.caps.has(flag)]);
    }
    const units = mask & ENABLE_BIT ? this.attributes.texture.units.map(({ enabled, genEnabled }) => copy({ enabled, genEnabled })) : null;
    return { groups: groups as Partial<Attributes>, caps, units };
  }
  private restore({ groups, caps, units }: Saved): void {
    Object.assign(this.attributes, groups);
    for (const [flag, on] of caps) if (on) this.caps.add(flag); else this.caps.delete(flag);
    units?.forEach((saved, i) => Object.assign(this.attributes.texture.units[i], saved));
  }
  push(mask: number): boolean { return this.saved.length < ATTRIB_STACK_DEPTH && !!this.saved.push(this.save(mask)); }
  pop(): boolean {
    const saved = this.saved.pop();
    if (saved) this.restore(saved);
    return !!saved;
  }
  /** wglCopyContext */
  copyTo(other: GLState, mask: number): void { other.restore(this.save(mask)); }

  pushClient(mask: number): boolean {
    if (this.savedClient.length >= ATTRIB_STACK_DEPTH) return false;
    this.savedClient.push({
      ...(mask & GL.CLIENT_PIXEL_STORE_BIT && { pack: copy(this.pack), unpack: copy(this.unpack) }), ...(mask & GL.CLIENT_VERTEX_ARRAY_BIT && { arrays: copy(this.arrays) }),
    });
    return true;
  }
  popClient(): boolean {
    const saved = this.savedClient.pop();
    if (saved) Object.assign(this, saved);
    return !!saved;
  }
}
