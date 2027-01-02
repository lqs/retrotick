/** One rendering context of OpenGL 1: the calls that change its state, draw and clear */
import * as GL from './constants';
import { Evaluators } from './evaluators';
import { Hits } from './hits';
import { Lists } from './lists';
import { mat4Inverse, mat4Multiply, transform, transformPlane } from './matrix';
import { Pipeline } from './pipeline';
import { Assembler } from './primitives';
import { Raster } from './raster';
import type { Attributes, GLState, Material, MatrixStack } from './state';
import type { GLSurface } from './surface';
import { Textures } from './textures';

const clamp = (value: number): number => Math.min(1, Math.max(0, value));
const MAX_SHININESS = 128, MAX_SPOT_EXPONENT = 128, MAX_SPOT_CUTOFF = 90, NO_SPOT = 180;
const MATERIAL_PARTS: Record<number, (keyof Material)[]> = {
  [GL.AMBIENT]: ['ambient'], [GL.DIFFUSE]: ['diffuse'], [GL.SPECULAR]: ['specular'], [GL.EMISSION]: ['emission'],
  [GL.AMBIENT_AND_DIFFUSE]: ['ambient', 'diffuse'], [GL.SHININESS]: ['shininess'], [GL.COLOR_INDEXES]: ['indexes'],
};
const CAPABILITIES = new Set([
  GL.POINT_SMOOTH, GL.LINE_SMOOTH, GL.LINE_STIPPLE, GL.POLYGON_SMOOTH, GL.POLYGON_STIPPLE, GL.CULL_FACE, GL.LIGHTING, GL.COLOR_MATERIAL, GL.FOG, GL.DEPTH_TEST,
  GL.STENCIL_TEST, GL.NORMALIZE, GL.ALPHA_TEST, GL.DITHER, GL.BLEND, GL.INDEX_LOGIC_OP, GL.COLOR_LOGIC_OP, GL.SCISSOR_TEST, GL.AUTO_NORMAL, GL.POLYGON_OFFSET_POINT,
  GL.POLYGON_OFFSET_LINE, GL.POLYGON_OFFSET_FILL, GL.RESCALE_NORMAL, GL.SHARED_TEXTURE_PALETTE,
  ...Array.from({ length: 9 }, (_, i) => [GL.MAP1_COLOR_4 + i, GL.MAP2_COLOR_4 + i]).flat(),
  ...Array.from({ length: GL.LIGHTS }, (_, i) => GL.LIGHT0 + i), ...Array.from({ length: GL.CLIP_PLANES }, (_, i) => GL.CLIP_PLANE0 + i),
]);

/** The groups of the state whose values are plain numbers, for `set` */
type Settings = Pick<Attributes, 'line' | 'point' | 'polygon' | 'depth' | 'stencil' | 'viewport' | 'colorBuffer' | 'scissor' | 'pixelMode' | 'accum'>;

export class GLContext {
  readonly pipeline: Pipeline;
  readonly assembler: Assembler;
  readonly hits: Hits;
  readonly raster: Raster;
  readonly evaluators: Evaluators;
  readonly textures: Textures;
  readonly lists: Lists;
  doubleBuffered = true;
  /** To be called when the window may have another size than before */
  sizeMayChange: (() => void) | null = null;

  constructor(readonly state: GLState, public surface: GLSurface) {
    this.pipeline = new Pipeline(state, surface);
    this.hits = new Hits(state);
    this.assembler = new Assembler(state, this.pipeline, this.hits);
    this.raster = new Raster(state, this.pipeline, this.hits);
    this.evaluators = new Evaluators(state, this.assembler);
    this.textures = new Textures(state, this.pipeline);
    this.lists = new Lists(state);
    const { viewport, scissor } = state.attributes;
    viewport.width = scissor.width = surface.width;
    viewport.height = scissor.height = surface.height;
  }

  /** Only the first error is kept until glGetError */
  fail(error: number): void { if (error && !this.state.error) this.state.error = error; }

  /** Carry a call out, or put it into the display list that is being made */
  submit(command: () => void): void { if (!this.lists.recording || this.lists.add(command)) command(); }

  /** Draw on another surface from now on */
  use(surface: GLSurface): void {
    this.pipeline.flush();
    this.surface = this.pipeline.surface = surface;
    this.pipeline.changingAll();
  }
  /** Draw everything that was asked for, and bring it to the canvas of the surface */
  show(): void {
    this.pipeline.flush();
    this.surface.show();
  }

  /** Change settings that are numbers; nothing happens when they are the same already */
  set<G extends keyof Settings>(group: G, values: Partial<Settings[G]>): void {
    const now = this.state.attributes[group] as Record<string, unknown>;
    const entries = Object.entries(values);
    if (entries.every(([key, value]) => now[key] === value || (Array.isArray(value) && value.every((v, i) => v === (now[key] as unknown[])[i])))) return;
    this.pipeline.changing('other');
    Object.assign(now, values);
  }

  isEnabled(cap: number): boolean | null {
    const { state: { caps }, textures: { unit } } = this;
    if (cap in unit.enabled) return unit.enabled[cap];
    if (cap >= GL.TEXTURE_GEN_S && cap <= GL.TEXTURE_GEN_Q) return unit.genEnabled[cap - GL.TEXTURE_GEN_S];
    return CAPABILITIES.has(cap) ? caps.has(cap) : null;
  }
  enable(cap: number, on: boolean): void {
    const now = this.isEnabled(cap), { state: { caps }, textures: { unit } } = this;
    if (now === null) { this.fail(GL.INVALID_ENUM); return; }
    if (now === on) return;
    if (cap === GL.COLOR_MATERIAL && !on) this.keepColorAsMaterial();
    this.pipeline.changing(cap in unit.enabled || (cap >= GL.TEXTURE_GEN_S && cap <= GL.TEXTURE_GEN_Q) || cap === GL.SHARED_TEXTURE_PALETTE ? 'texture' : 'other');
    if (cap in unit.enabled) unit.enabled[cap] = on;
    else if (cap >= GL.TEXTURE_GEN_S && cap <= GL.TEXTURE_GEN_Q) unit.genEnabled[cap - GL.TEXTURE_GEN_S] = on;
    else if (on) caps.add(cap);
    else caps.delete(cap);
  }

  // Matrices

  /** Change the matrix at the top of the current stack */
  private changeMatrix(change: (stack: MatrixStack) => boolean | void, error = 0): void {
    this.pipeline.changing('matrix');
    if (change(this.state.matrices) === false) this.fail(error);
  }
  loadMatrix(m: ArrayLike<number>): void { this.changeMatrix(stack => { stack.top = Float32Array.from(m); }); }
  multiply(m: ArrayLike<number>): void { this.changeMatrix(stack => { stack.top = mat4Multiply(stack.top, Float32Array.from(m)); }); }
  pushMatrix(): void { if (!this.state.matrices.push()) this.fail(GL.STACK_OVERFLOW); }
  popMatrix(): void { this.changeMatrix(stack => stack.pop(), GL.STACK_UNDERFLOW); }

  // Lights and materials

  private materials(face: number): Material[] {
    const { front, back } = this.state.attributes.lighting;
    return face === GL.FRONT ? [front] : face === GL.BACK ? [back] : face === GL.FRONT_AND_BACK ? [front, back] : [];
  }
  /** With GL_COLOR_MATERIAL parts of the material are the current colour: they stay so when it ends */
  keepColorAsMaterial(): void {
    const { attributes: { lighting: { colorFace, colorMode }, current: { color } }, caps } = this.state;
    if (caps.has(GL.COLOR_MATERIAL)) for (const material of this.materials(colorFace)) for (const part of MATERIAL_PARTS[colorMode]) Object.assign(material, { [part]: [...color] });
  }
  material(face: number, name: number, values: number[]): void {
    const materials = this.materials(face), parts = MATERIAL_PARTS[name];
    if (!materials.length || !parts) { this.fail(GL.INVALID_ENUM); return; }
    if (name === GL.SHININESS && !(values[0] >= 0 && values[0] <= MAX_SHININESS)) { this.fail(GL.INVALID_VALUE); return; }
    const value = name === GL.SHININESS ? values[0] : values;
    const same = materials.every(material => parts.every(part => (Array.isArray(value) ? value.every((v, i) => v === (material[part] as number[])[i]) : material[part] === value)));
    if (same) return;
    this.assembler.split();
    this.pipeline.changing('light');
    for (const material of materials) for (const part of parts) Object.assign(material, { [part]: value });
  }
  light(which: number, name: number, values: number[]): void {
    const light = this.state.attributes.lighting.lights[which - GL.LIGHT0], { modelview } = this.state, [value] = values;
    if (!light) { this.fail(GL.INVALID_ENUM); return; }
    this.pipeline.changing('light');
    switch (name) {
      case GL.AMBIENT: light.ambient = values; break;
      case GL.DIFFUSE: light.diffuse = values; break;
      case GL.SPECULAR: light.specular = values; break;
      case GL.POSITION: light.position = transform(modelview.top, values); break;
      case GL.SPOT_DIRECTION: light.spotDirection = transform(modelview.top, [values[0], values[1], values[2], 0]).slice(0, 3); break;
      case GL.SPOT_EXPONENT: if (value >= 0 && value <= MAX_SPOT_EXPONENT) light.spotExponent = value; else this.fail(GL.INVALID_VALUE); break;
      case GL.SPOT_CUTOFF: if ((value >= 0 && value <= MAX_SPOT_CUTOFF) || value === NO_SPOT) light.spotCutoff = value; else this.fail(GL.INVALID_VALUE); break;
      case GL.CONSTANT_ATTENUATION: case GL.LINEAR_ATTENUATION: case GL.QUADRATIC_ATTENUATION:
        if (value >= 0) light.attenuation[name - GL.CONSTANT_ATTENUATION] = value; else this.fail(GL.INVALID_VALUE); break;
      default: this.fail(GL.INVALID_ENUM);
    }
  }
  lightModel(name: number, values: number[]): void {
    const { lighting } = this.state.attributes;
    this.pipeline.changing('light');
    if (name === GL.LIGHT_MODEL_AMBIENT) lighting.ambient = values;
    else if (name === GL.LIGHT_MODEL_LOCAL_VIEWER) lighting.localViewer = !!values[0];
    else if (name === GL.LIGHT_MODEL_TWO_SIDE) lighting.twoSide = !!values[0];
    else this.fail(GL.INVALID_ENUM);
  }
  colorMaterial(face: number, mode: number): void {
    if (!this.materials(face).length || !MATERIAL_PARTS[mode] || mode === GL.SHININESS) { this.fail(GL.INVALID_ENUM); return; }
    this.keepColorAsMaterial();
    this.pipeline.changing('light');
    Object.assign(this.state.attributes.lighting, { colorFace: face, colorMode: mode });
  }
  shadeModel(model: number): void {
    if (model !== GL.FLAT && model !== GL.SMOOTH) { this.fail(GL.INVALID_ENUM); return; }
    if (this.state.attributes.lighting.shadeModel === model) return;
    this.pipeline.changing('light');
    this.state.attributes.lighting.shadeModel = model;
  }

  fog(name: number, values: number[]): void {
    const { fog } = this.state.attributes, [value] = values;
    this.pipeline.changing('other');
    switch (name) {
      case GL.FOG_MODE: if ([GL.EXP, GL.EXP2, GL.FOG_LINEAR].includes(value)) fog.mode = value; else this.fail(GL.INVALID_ENUM); break;
      case GL.FOG_DENSITY: if (value >= 0) fog.density = value; else this.fail(GL.INVALID_VALUE); break;
      case GL.FOG_START: fog.start = value; break;
      case GL.FOG_END: fog.end = value; break;
      case GL.FOG_INDEX: fog.index = value; break;
      case GL.FOG_COLOR: fog.color = values.map(clamp); break;
      default: this.fail(GL.INVALID_ENUM);
    }
  }
  clipPlane(which: number, equation: number[]): void {
    const { clipPlanes } = this.state.attributes.transform, i = which - GL.CLIP_PLANE0;
    if (!(i in clipPlanes)) { this.fail(GL.INVALID_ENUM); return; }
    this.pipeline.changing('other');
    clipPlanes[i] = this.toEye(equation);
  }
  /** A plane given in object coordinates, in eye coordinates */
  private toEye(plane: number[]): number[] {
    const inverse = mat4Inverse(this.state.modelview.top);
    return inverse ? transformPlane(plane, inverse) : plane;
  }
  texGen(coordinate: number, name: number, values: number[]): void {
    const gen = this.textures.unit.gen[coordinate - GL.S];
    if (!gen) { this.fail(GL.INVALID_ENUM); return; }
    this.pipeline.changing('texture');
    if (name === GL.OBJECT_PLANE) gen.object = values;
    else if (name === GL.EYE_PLANE) gen.eye = this.toEye(values);
    else if (name === GL.TEXTURE_GEN_MODE && (values[0] === GL.EYE_LINEAR || values[0] === GL.OBJECT_LINEAR || (values[0] === GL.SPHERE_MAP && coordinate < GL.S + 2))) [gen.mode] = values;
    else this.fail(GL.INVALID_ENUM);
  }

  // The stack of attributes

  pushAttributes(mask: number): void { if (!this.state.push(mask)) this.fail(GL.STACK_OVERFLOW); }
  popAttributes(): void {
    this.pipeline.changingAll();
    if (!this.state.pop()) this.fail(GL.STACK_UNDERFLOW);
  }

  clear(mask: number): void {
    const { state: { attributes: a, renderMode }, pipeline, surface: { gl } } = this;
    if (mask & ~(GL.COLOR_BUFFER_BIT | GL.DEPTH_BUFFER_BIT | GL.STENCIL_BUFFER_BIT | GL.ACCUM_BUFFER_BIT)) { this.fail(GL.INVALID_VALUE); return; }
    if (renderMode !== GL.RENDER) return;
    pipeline.flush();
    pipeline.applySettings();
    const [r, g, b, alpha] = a.colorBuffer.clear;
    gl.clearColor(r, g, b, alpha);
    gl.clearDepth(a.depth.clear);
    gl.clearStencil(a.stencil.clear);
    const buffers = mask & ~GL.ACCUM_BUFFER_BIT;
    if (buffers) gl.clear(buffers);
    if (mask & GL.ACCUM_BUFFER_BIT) this.raster.clearAccumulated();
    this.surface.touched();
  }
}
