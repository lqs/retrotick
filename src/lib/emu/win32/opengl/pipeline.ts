/** Vertices on their way to WebGL. Those drawn with the same state are collected and go together */
import * as GL from './constants';
import { mat3NormalFromMat4, mat4Multiply } from './matrix';
import { baseFormat, type Texture } from './objects';
import { fragmentShader, vertexShader, type Features, type UnitFeatures } from './shader';
import type { GLState, TextureUnit } from './state';
import type { GLSurface, Program } from './surface';

/** Floats of one vertex: position, normal, edge flag, colour, coordinates for two textures, offset in pixels, place on a stippled line */
export const STRIDE = 24, NORMAL = 4, EDGE = 7, COLOR = 8, TEXCOORD = 12, OFFSET = 20;
const ATTRIBUTES: [size: number, at: number][] = [[4, 0], [3, NORMAL], [4, COLOR], [4, TEXCOORD], [4, TEXCOORD + 4], [3, OFFSET]];
const MAX_VERTICES = 0x10000, FLOAT_BYTES = 4;

/** What the collected vertices are parts of: some settings are for polygons only */
export const KIND_POLYGON = 0, KIND_LINE = 1, KIND_WIDE_LINE = 2, KIND_POINT = 3;
/** Groups of state that uniforms are made from */
type Group = 'matrix' | 'light' | 'texture' | 'other';

/** Blend factors that do what a logical operation does to black and white; `color`: to the inverted colour, or to white */
interface LogicOp { source: number; destination: number; color?: 'inverted' | 'white' }
const LOGIC_OPS: Record<number, LogicOp> = {
  0x1500: { source: GL.ZERO, destination: GL.ZERO }, 0x1501: { source: GL.DST_COLOR, destination: GL.ZERO },
  0x1502: { source: GL.ONE_MINUS_DST_COLOR, destination: GL.ZERO }, 0x1503: { source: GL.ONE, destination: GL.ZERO },
  0x1504: { source: GL.ZERO, destination: GL.ONE_MINUS_SRC_COLOR }, 0x1505: { source: GL.ZERO, destination: GL.ONE },
  0x1506: { source: GL.ONE_MINUS_DST_COLOR, destination: GL.ONE_MINUS_SRC_COLOR }, 0x1507: { source: GL.ONE, destination: GL.ONE_MINUS_SRC_COLOR },
  0x1508: { source: GL.ONE_MINUS_DST_COLOR, destination: GL.ZERO, color: 'inverted' }, 0x1509: { source: GL.ONE_MINUS_DST_COLOR, destination: GL.ONE_MINUS_SRC_COLOR, color: 'inverted' },
  0x150A: { source: GL.ONE_MINUS_DST_COLOR, destination: GL.ZERO, color: 'white' }, 0x150B: { source: GL.ONE, destination: GL.ONE_MINUS_SRC_COLOR },
  0x150C: { source: GL.ONE, destination: GL.ZERO, color: 'inverted' }, 0x150D: { source: GL.ONE, destination: GL.ONE_MINUS_SRC_COLOR, color: 'inverted' },
  0x150E: { source: GL.ONE, destination: GL.ONE_MINUS_SRC_COLOR, color: 'inverted' }, 0x150F: { source: GL.ONE, destination: GL.ZERO, color: 'white' },
};

let lastVersion = 0;

export class Pipeline {
  vertices = new Float32Array(0x400 * STRIDE);
  vertexCount = 0;
  private indices = new Uint32Array(0x1000);
  private indexCount = 0;
  kind = KIND_POLYGON;
  private versions: Record<Group, number> = { matrix: ++lastVersion, light: ++lastVersion, texture: ++lastVersion, other: ++lastVersion };
  private program: Program | null = null;
  private features: Features | null = null;
  private textures: (Texture | null)[] = [];
  private vertexArray: WebGLVertexArrayObject | null = null;
  private buffers: WebGLBuffer[] = [];
  private surfaceOfBuffers: GLSurface | null = null;
  private transform: Float32Array = new Float32Array(16);
  private transformVersion = 0;

  constructor(private state: GLState, public surface: GLSurface) {}

  /** To be called before a change of the state: what was collected is drawn as it was */
  changing(group: Group): void {
    if (this.indexCount) this.flush();
    this.versions[group] = ++lastVersion;
    if (group !== 'matrix') this.program = null;
  }
  changingAll(): void {
    this.flush();
    for (const group of Object.keys(this.versions) as Group[]) this.versions[group] = ++lastVersion;
    this.program = null;
  }

  /** From object to clip coordinates */
  get toClip(): Float32Array {
    if (this.transformVersion !== this.versions.matrix) {
      this.transform = mat4Multiply(this.state.projection.top, this.state.modelview.top);
      this.transformVersion = this.versions.matrix;
    }
    return this.transform;
  }

  /** Room for one more vertex: the place in `vertices` where it goes */
  reserve(): number {
    const at = this.vertexCount * STRIDE;
    if (at + STRIDE > this.vertices.length) {
      const larger = new Float32Array(this.vertices.length * 2);
      larger.set(this.vertices);
      this.vertices = larger;
    }
    this.vertexCount++;
    return at;
  }
  /** Vertices that were collected without being part of anything */
  drop(first: number): void { this.vertexCount = first; }

  /** Say what the next indices are for; what was collected for something else is drawn. `first`: the vertices from there on are kept */
  start(kind: number, first: number): number {
    if (this.kind === kind && this.vertexCount < MAX_VERTICES) return first;
    if (this.indexCount) {
      const kept = this.vertices.slice(first * STRIDE, this.vertexCount * STRIDE);
      this.vertexCount = first;
      this.flush();
      this.vertices.set(kept);
      this.vertexCount = kept.length / STRIDE;
      first = 0;
    }
    if (this.kind !== kind) this.program = null;
    this.kind = kind;
    return first;
  }
  add(...indices: number[]): void { for (const index of indices) this.index(index); }
  index(vertex: number): void {
    if (this.indexCount === this.indices.length) {
      const larger = new Uint32Array(this.indices.length * 2);
      larger.set(this.indices);
      this.indices = larger;
    }
    this.indices[this.indexCount++] = vertex;
  }

  /** The texture that a unit applies: a picture of two dimensions goes before one of one dimension */
  textureOf(unit: TextureUnit): Texture | null {
    for (const target of [GL.TEXTURE_2D, GL.TEXTURE_1D]) {
      if (!unit.enabled[target]) continue;
      const texture = this.state.objects.texture(target, unit.bound[target]);
      return texture.complete ? texture : null;
    }
    return null;
  }

  private unitFeatures(unit: TextureUnit, texture: Texture | null): UnitFeatures | null {
    if (!texture) return null;
    const level = texture.levels.get(0)!;
    const palette = this.state.caps.has(GL.SHARED_TEXTURE_PALETTE) ? this.state.objects.sharedPalette : texture.palette;
    const base = level.indices ? baseFormat(palette?.internalFormat ?? GL.RGBA)! : baseFormat(level.internalFormat)!;
    const { envMode, combineRgb: rgb, combineAlpha: alpha, sourceRgb, sourceAlpha, operandRgb, operandAlpha } = unit;
    return {
      oneDimensional: texture.target === GL.TEXTURE_1D, base, mode: envMode, gen: unit.gen.map(({ mode }, i) => (unit.genEnabled[i] ? mode : 0)),
      combine: envMode === GL.COMBINE ? { rgb, alpha, sourceRgb, sourceAlpha, operandRgb, operandAlpha } : null,
    };
  }

  private chooseProgram(): Program {
    const { state: { attributes: a, caps }, kind } = this, lit = caps.has(GL.LIGHTING), polygon = kind === KIND_POLYGON;
    const range = (count: number, first: number): number[] => Array.from({ length: count }, (_, i) => i).filter(i => caps.has(first + i));
    this.textures = a.texture.units.map(unit => this.textureOf(unit));
    const face = a.lighting.colorFace;
    const features = this.features = {
      lit, lights: lit ? range(GL.LIGHTS, GL.LIGHT0) : [], localViewer: lit && a.lighting.localViewer, twoSide: lit && a.lighting.twoSide && polygon,
      colorFaces: lit && caps.has(GL.COLOR_MATERIAL) ? (face !== GL.BACK ? 1 : 0) | (face !== GL.FRONT ? 2 : 0) : 0, colorMode: a.lighting.colorMode,
      normalize: caps.has(GL.NORMALIZE) || caps.has(GL.RESCALE_NORMAL), flat: a.lighting.shadeModel === GL.FLAT,
      clipPlanes: range(GL.CLIP_PLANES, GL.CLIP_PLANE0), fog: caps.has(GL.FOG) ? a.fog.mode : 0, alphaFunc: caps.has(GL.ALPHA_TEST) ? a.colorBuffer.alphaFunc : GL.ALWAYS,
      lineStipple: kind === KIND_WIDE_LINE && caps.has(GL.LINE_STIPPLE), polygonStipple: polygon && caps.has(GL.POLYGON_STIPPLE),
      roundPoints: kind === KIND_POINT && caps.has(GL.POINT_SMOOTH) && a.point.size > 1, logicColor: (caps.has(GL.COLOR_LOGIC_OP) && LOGIC_OPS[a.colorBuffer.logicOp]?.color) || null,
      units: a.texture.units.map((unit, i) => this.unitFeatures(unit, this.textures[i])),
    };
    return this.surface.program(JSON.stringify(features), () => [vertexShader(features), fragmentShader(features)]);
  }

  /** The settings that WebGL keeps itself, for drawing and clearing */
  applySettings(): void {
    const { surface, state: { attributes: a, caps } } = this, { gl } = surface, { viewport: v, scissor: s, stencil, colorBuffer: c, polygon } = a, isPolygon = this.kind === KIND_POLYGON;
    surface.set('viewport', (x: number, y: number, w: number, h: number) => gl.viewport(x, y, w, h), v.x, v.y, v.width, v.height);
    // WebGL wants the nearer end of the range first: for the other order the transformation turns the depths round
    surface.set('depthRange', (near: number, far: number) => gl.depthRange(near, far), Math.min(v.near, v.far), Math.max(v.near, v.far));
    surface.enable(gl.SCISSOR_TEST, caps.has(GL.SCISSOR_TEST));
    surface.set('scissor', (x: number, y: number, w: number, h: number) => gl.scissor(x, y, w, h), s.x, s.y, s.width, s.height);
    surface.enable(gl.DEPTH_TEST, caps.has(GL.DEPTH_TEST));
    surface.set('depthFunc', (func: number) => gl.depthFunc(func), a.depth.func);
    surface.set('depthMask', (mask: boolean) => gl.depthMask(mask), a.depth.mask);
    surface.enable(gl.STENCIL_TEST, caps.has(GL.STENCIL_TEST));
    surface.set('stencilFunc', (func: number, ref: number, mask: number) => gl.stencilFunc(func, ref, mask), stencil.func, stencil.ref, stencil.valueMask);
    surface.set('stencilOp', (fail: number, zfail: number, pass: number) => gl.stencilOp(fail, zfail, pass), stencil.fail, stencil.depthFail, stencil.pass);
    surface.set('stencilMask', (mask: number) => gl.stencilMask(mask), stencil.writeMask);
    surface.enable(gl.DITHER, caps.has(GL.DITHER));
    surface.enable(gl.CULL_FACE, isPolygon && caps.has(GL.CULL_FACE));
    surface.set('cullFace', (face: number) => gl.cullFace(face), polygon.cullMode);
    surface.set('frontFace', (face: number) => gl.frontFace(face), polygon.frontFace);
    surface.enable(gl.POLYGON_OFFSET_FILL, isPolygon && caps.has(GL.POLYGON_OFFSET_FILL));
    surface.set('polygonOffset', (factor: number, units: number) => gl.polygonOffset(factor, units), polygon.offsetFactor, polygon.offsetUnits);
    const logic = caps.has(GL.COLOR_LOGIC_OP) ? LOGIC_OPS[c.logicOp] : undefined, [r, g, b, alpha] = c.mask.map(on => on && c.drawBuffer !== GL.NONE);
    surface.set('colorMask', (...mask: [boolean, boolean, boolean, boolean]) => gl.colorMask(...mask), r, g, b, alpha);
    surface.enable(gl.BLEND, !!logic || caps.has(GL.BLEND));
    surface.set('blendEquation', (equation: number) => gl.blendEquation(equation), logic ? gl.FUNC_ADD : c.equation);
    surface.set('blendFunc', (from: number, to: number) => gl.blendFunc(from, to), logic?.source ?? c.source, logic?.destination ?? c.destination);
    const [cr, cg, cb, ca] = c.blendColor;
    surface.set('blendColor', (...color: [number, number, number, number]) => gl.blendColor(...color), cr, cg, cb, ca);
  }

  private setUniforms(program: Program): void {
    const { surface: { gl }, state: { attributes: a, modelview, textureMatrices }, versions, features } = this, at = program.uniform;
    const outdated = (group: Group): boolean => program.versions[group] !== versions[group] && !!(program.versions[group] = versions[group]);
    const flat = (vectors: number[][]): number[] => vectors.flatMap(v => [...v, 0, 0, 0, 0].slice(0, 4));
    const { viewport, lighting: l, fog } = a;
    const turned = viewport.near > viewport.far ? 1 : 0;
    const matrices = outdated('matrix');
    if (matrices || program.versions.turned !== turned) {
      const transform = Float32Array.from(this.toClip);
      if (turned) for (let i = 2; i < 16; i += 4) transform[i] = -transform[i];
      program.versions.turned = turned;
      gl.uniformMatrix4fv(at('uModelview'), false, modelview.top);
      gl.uniformMatrix4fv(at('uTransform'), false, transform);
      gl.uniformMatrix3fv(at('uNormalMatrix'), false, mat3NormalFromMat4(modelview.top));
      for (let u = 0; u < features!.units.length; u++) if (features!.units[u]) gl.uniformMatrix4fv(at(`uTextureMatrix${u}`), false, textureMatrices[u].top);
    }
    if (features!.lit && outdated('light')) {
      const { lights, front, back } = l;
      gl.uniform4fv(at('uLightPosition'), flat(lights.map(light => light.position)));
      gl.uniform4fv(at('uLightSpot'), flat(lights.map(({ spotDirection: [x, y, z], spotCutoff }) => {
        const length = Math.hypot(x, y, z) || 1;
        return [x / length, y / length, z / length, spotCutoff === 180 ? -1 : Math.cos(spotCutoff * Math.PI / 180)];
      })));
      gl.uniform4fv(at('uLightFactors'), flat(lights.map(light => [...light.attenuation, light.spotExponent])));
      gl.uniform4fv(at('uLightAmbient'), flat(lights.map(light => light.ambient)));
      gl.uniform4fv(at('uLightDiffuse'), flat(lights.map(light => light.diffuse)));
      gl.uniform4fv(at('uLightSpecular'), flat(lights.map(light => light.specular)));
      gl.uniform4fv(at('uMaterial'), flat([front, back].flatMap(m => [m.ambient, m.diffuse, m.specular, m.emission])));
      gl.uniform2f(at('uShininess'), front.shininess, back.shininess);
      gl.uniform4fv(at('uModelAmbient'), l.ambient);
    }
    if (outdated('texture')) {
      features!.units.forEach((unit, u) => {
        if (!unit) return;
        const { envColor, rgbScale, alphaScale, gen } = a.texture.units[u];
        gl.uniform1i(at(`uTexture${u}`), u);
        gl.uniform4fv(at(`uEnvColor${u}`), envColor);
        gl.uniform2f(at(`uEnvScale${u}`), rgbScale, alphaScale);
        gl.uniform4fv(at(`uGen${u}`), flat(gen.map(({ mode, object, eye }) => (mode === GL.OBJECT_LINEAR ? object : eye))));
      });
    }
    if (outdated('other')) {
      gl.uniform2f(at('uPixel'), 2 / (viewport.width || 1), 2 / (viewport.height || 1));
      gl.uniform1f(at('uPointSize'), Math.max(1, a.point.size));
      if (features!.clipPlanes.length) gl.uniform4fv(at('uClipPlane'), flat(features!.clipPlanes.map(i => a.transform.clipPlanes[i])));
      gl.uniform1f(at('uAlphaRef'), Math.round(a.colorBuffer.alphaRef * 255));
      gl.uniform3f(at('uFog'), fog.density, fog.end, 1 / (fog.end - fog.start || 1e-6));
      gl.uniform3f(at('uFogColor'), fog.color[0], fog.color[1], fog.color[2]);
      gl.uniform2i(at('uLineStipple'), a.line.factor, a.line.pattern);
      if (features!.polygonStipple) gl.uniform1uiv(at('uPolygonStipple[0]'), a.polygonStipple.rows.map(row => row >>> 0));
    }
  }

  private bindBuffers(): void {
    const { surface } = this, { gl } = surface;
    if (this.surfaceOfBuffers !== surface) {
      this.surfaceOfBuffers = surface;
      this.vertexArray = gl.createVertexArray();
      this.buffers = [gl.createBuffer()!, gl.createBuffer()!];
      gl.bindVertexArray(this.vertexArray);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[0]);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers[1]);
      ATTRIBUTES.forEach(([size, at], i) => {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, size, gl.FLOAT, false, STRIDE * FLOAT_BYTES, at * FLOAT_BYTES);
      });
    } else {
      gl.bindVertexArray(this.vertexArray);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[0]);
    }
    gl.bufferData(gl.ARRAY_BUFFER, this.vertices.subarray(0, this.vertexCount * STRIDE), gl.STREAM_DRAW);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.indices.subarray(0, this.indexCount), gl.STREAM_DRAW);
  }

  /** Draw what was collected */
  flush(): void {
    const { indexCount, surface, state } = this, { gl } = surface;
    if (!indexCount) return;
    this.program ??= this.chooseProgram();
    const { program } = this;
    gl.useProgram(program.program);
    this.setUniforms(program);
    this.applySettings();
    this.textures.forEach((texture, unit) => { if (texture) surface.bindTexture(unit, texture, state.objects, state.caps.has(GL.SHARED_TEXTURE_PALETTE)); });
    this.bindBuffers();
    const { cullMode } = state.attributes.polygon, culled = this.kind === KIND_POLYGON && cullMode === GL.FRONT_AND_BACK && state.caps.has(GL.CULL_FACE);
    if (!culled) gl.drawElements(this.kind === KIND_LINE ? gl.LINES : this.kind === KIND_POINT ? gl.POINTS : gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);
    surface.touched();
    this.indexCount = this.vertexCount = 0;
  }
}
