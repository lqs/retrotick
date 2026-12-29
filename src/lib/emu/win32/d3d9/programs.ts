import { RS, SAMP, TS, TSS } from './constants';
import { bitsToFloat, SAMPLERS, STAGES, type DeviceState, type Shader } from './device-state';
import { fixedPixelKey, fixedPixelShader, fixedVertexKey, fixedVertexShader, pointSizeOf } from './fixed-function';
import { colorOf } from './gl-state';
import type { GL } from './resources';
import { SamplerType, translateShader, type TranslatedShader, type UniformSetter } from './shader-glsl';
import { pixelSource, vertexSource } from './shader-source';
import { isColor, type VertexElement } from './vertex-format';

const D3DTTFF_PROJECTED = 0x100;
/** Slightly less than half a pixel, so that edges through pixel centers fall to the same side everywhere */
const PIXEL_OFFSET = 63 / 64;

export interface Program {
  program: WebGLProgram;
  vertex: TranslatedShader;
  pixel: TranslatedShader;
  /** Position of a uniform; null if the shader does not use it */
  at(name: string): WebGLUniformLocation | null;
  vertexConstants: number;
  pixelConstants: number;
}

/** WebGL programs for the shaders and states in use */
export class Programs {
  private readonly shaders = new Map<string, TranslatedShader>();
  private readonly compiled = new Map<string, WebGLShader>();
  private readonly programs = new Map<string, Program | null>();
  private current: Program | null = null;

  constructor(private readonly gl: GL) {}

  /** Make the program for the state the current one, with its uniforms set */
  use(state: DeviceState, elements: VertexElement[]): Program | null {
    const types = state.textures.map(t => (!t ? 0 : t.description.kind === 'cube' ? SamplerType.cube : t.description.kind === 'volume' ? SamplerType.volume : SamplerType.flat));
    const { vertexShader: vs, pixelShader: ps } = state;
    const usesVertexShader = vs !== null && !elements.some(e => e.usage === 9);
    const vertexKey = usesVertexShader ? `v${vs.id}` : fixedVertexKey(state, elements);
    const vertex = this.cached(vertexKey, () => (usesVertexShader ? translateShader(vs.parsed) : fixedVertexShader(state, elements)));
    const [pixelKey, pixel] = this.pixelShader(state, ps, types);

    let colorInputs = 0;
    for (const { register, usage, usageIndex } of vertex.inputs) {
      if (elements.some(e => e.usage === usage && e.usageIndex === usageIndex && isColor(e.type))) colorInputs |= 1 << register;
    }
    let srgbSamplers = 0;
    for (const i of pixel.samplers.keys()) if (state.sampler(i, SAMP.srgbTexture)) srgbSamplers |= 1 << i;
    const { render } = state, fog = render[RS.fogEnable] !== 0 && pixel.major < 3;
    const fogMode = fog ? render[RS.fogTableMode] : 0, projection = state.transform(TS.projection);
    const fogByDistance = projection[3] !== 0 || projection[7] !== 0 || projection[11] !== 0 || projection[15] !== 1;
    const variant = { srgbSamplers, srgbWrite: render[RS.srgbWriteEnable] !== 0, alphaTest: render[RS.alphaTestEnable] ? render[RS.alphaFunc] : 0, fog, fogMode, fogByDistance };

    const key = `${vertexKey}|${colorInputs}|${pixelKey}|${Object.values(variant).join()}`;
    let program = this.programs.get(key);
    if (program === undefined) {
      program = this.link(vertexSource(vertex, { colorInputs, varyings: pixel.varyings }), pixelSource(pixel, variant), vertex, pixel);
      this.programs.set(key, program);
    }
    if (!program) return null;
    if (this.current !== program) { this.gl.useProgram(program.program); this.current = program; }
    this.setUniforms(program, state);
    return program;
  }

  private cached(key: string, make: () => TranslatedShader): TranslatedShader {
    let shader = this.shaders.get(key);
    if (!shader) this.shaders.set(key, shader = make());
    return shader;
  }

  private pixelShader(state: DeviceState, ps: Shader | null, types: number[]): [string, TranslatedShader] {
    if (!ps) {
      const key = fixedPixelKey(state, types);
      return [key, this.cached(key, () => fixedPixelShader(state, types))];
    }
    if (ps.parsed.major >= 2) return [`p${ps.id}`, this.cached(`p${ps.id}`, () => translateShader(ps.parsed))];
    let projected = 0;
    for (let i = 0; i < STAGES; i++) if (state.stage(i, TSS.textureTransformFlags) & D3DTTFF_PROJECTED) projected |= 1 << i;
    const key = `p${ps.id}.${projected}.${types.slice(0, STAGES).join('')}`;
    return [key, this.cached(key, () => translateShader(ps.parsed, { projected, samplerTypes: i => types[i] }))];
  }

  private compile(type: number, source: string): WebGLShader {
    const known = this.compiled.get(source);
    if (known) return known;
    const { gl } = this, shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    this.compiled.set(source, shader);
    return shader;
  }

  private link(vertexText: string, pixelText: string, vertex: TranslatedShader, pixel: TranslatedShader): Program | null {
    const { gl } = this, program = gl.createProgram()!;
    const shaders = [this.compile(gl.VERTEX_SHADER, vertexText), this.compile(gl.FRAGMENT_SHADER, pixelText)];
    for (const shader of shaders) gl.attachShader(program, shader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn('[D3D9] shader rejected:', gl.getProgramInfoLog(program), ...shaders.map(s => gl.getShaderInfoLog(s)));
      return null;
    }
    const places = new Map<string, WebGLUniformLocation | null>();
    const at = (name: string): WebGLUniformLocation | null => {
      let place = places.get(name);
      if (place === undefined) places.set(name, place = gl.getUniformLocation(program, name));
      return place;
    };
    gl.useProgram(program);
    this.current = null;
    for (let i = 0; i < SAMPLERS; i++) if (pixel.samplers.has(i)) gl.uniform1i(at(`s${i}`), i);
    return { program, vertex, pixel, at, vertexConstants: 0, pixelConstants: 0 };
  }

  private setUniforms(program: Program, state: DeviceState): void {
    const { gl } = this, { at, vertex, pixel } = program, { render, viewport } = state;
    gl.uniform2f(at('halfPixel'), PIXEL_OFFSET / Math.max(1, viewport.width), PIXEL_OFFSET / Math.max(1, viewport.height));
    if (at('pointSize')) gl.uniform1f(at('pointSize'), pointSizeOf(state));
    if (at('alphaRef')) gl.uniform1f(at('alphaRef'), render[RS.alphaRef] & 0xFF);
    if (at('fogColor')) {
      const [r, g, b] = colorOf(render[RS.fogColor]);
      gl.uniform3f(at('fogColor'), r, g, b);
      if (at('fogRange')) gl.uniform3f(at('fogRange'), bitsToFloat(render[RS.fogStart]), bitsToFloat(render[RS.fogEnd]), bitsToFloat(render[RS.fogDensity]));
    }
    if (program.vertexConstants !== state.vertexConstants) {
      program.vertexConstants = state.vertexConstants;
      this.setConstants(at, 'v', vertex, state.vertexFloats, state.vertexInts, state.vertexBools);
    }
    if (program.pixelConstants !== state.pixelConstants) {
      program.pixelConstants = state.pixelConstants;
      this.setConstants(at, 'p', pixel, state.pixelFloats, state.pixelInts, state.pixelBools);
    }
    if (pixel.usesBump) this.setBump(at, state);
    const set: UniformSetter = {
      vec4: (name, values) => { if (at(name)) gl.uniform4fv(at(name), values); },
      mat4: (name, values) => { if (at(name)) gl.uniformMatrix4fv(at(name), false, values); },
    };
    vertex.setUniforms?.(set);
    pixel.setUniforms?.(set);
  }

  private setConstants(at: Program['at'], prefix: string, shader: TranslatedShader, floats: Float32Array, ints: Int32Array, bools: Int32Array): void {
    const { gl } = this;
    if (shader.floatCount && at(`${prefix}c`)) {
      let values = floats.subarray(0, shader.floatCount * 4);
      if (shader.overrides) {
        values = values.slice();
        for (const [index, own] of shader.overrides) values.set(own, index * 4);
      }
      gl.uniform4fv(at(`${prefix}c`), values);
    }
    if (shader.usesInts) gl.uniform4iv(at(`${prefix}i`), ints);
    if (shader.usesBools) gl.uniform1iv(at(`${prefix}b`), bools);
  }

  private setBump(at: Program['at'], state: DeviceState): void {
    const stages = Array.from({ length: STAGES }, (_, i) => i), get = (i: number, name: number): number => bitsToFloat(state.stage(i, name));
    // The matrix is given as 00, 01, 10, 11; u takes the first and the third
    this.gl.uniform4fv(at('bump'), stages.flatMap(i => [0, 1, 2, 3].map(k => get(i, TSS.bumpEnvMat00 + k))));
    if (at('luminance')) this.gl.uniform2fv(at('luminance'), stages.flatMap(i => [get(i, TSS.bumpEnvLScale), get(i, TSS.bumpEnvLOffset)]));
  }
}
