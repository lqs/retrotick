import { RS, SAMP } from './constants';
import { bitsToFloat, type DeviceState } from './device-state';
import type { GL } from './resources';

const CULL_NONE = 1, CULL_CW = 2;
const DEPTH_UNITS = 2 ** 24;
const Filter = { none: 0, point: 1, linear: 2, anisotropic: 3 } as const;

/** Give the render states to WebGL, but for those that are part of the shaders */
export class GlState {
  private version = 0;
  private opaque = false;
  private readonly samplers = new Map<string, WebGLSampler>();
  private readonly blends: number[];
  private readonly blendOps: number[];
  private readonly comparisons: number[];
  private readonly stencilOps: number[];
  private readonly anisotropy: EXT_texture_filter_anisotropic | null;

  constructor(private readonly gl: GL) {
    this.blends = [
      gl.ONE, gl.ZERO, gl.ONE, gl.SRC_COLOR, gl.ONE_MINUS_SRC_COLOR, gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.DST_ALPHA, gl.ONE_MINUS_DST_ALPHA,
      gl.DST_COLOR, gl.ONE_MINUS_DST_COLOR, gl.SRC_ALPHA_SATURATE, gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.CONSTANT_COLOR, gl.ONE_MINUS_CONSTANT_COLOR,
    ];
    this.blendOps = [gl.FUNC_ADD, gl.FUNC_ADD, gl.FUNC_SUBTRACT, gl.FUNC_REVERSE_SUBTRACT, gl.MIN, gl.MAX];
    this.comparisons = [gl.ALWAYS, gl.NEVER, gl.LESS, gl.EQUAL, gl.LEQUAL, gl.GREATER, gl.NOTEQUAL, gl.GEQUAL, gl.ALWAYS];
    this.stencilOps = [gl.KEEP, gl.KEEP, gl.ZERO, gl.REPLACE, gl.INCR, gl.DECR, gl.INVERT, gl.INCR_WRAP, gl.DECR_WRAP];
    this.anisotropy = gl.getExtension('EXT_texture_filter_anisotropic');
  }

  /** Something else has changed the state of WebGL */
  invalidate(): void { this.version = 0; }

  /** `opaque`: the target stores no alpha, which then counts as 1 */
  apply(state: DeviceState, opaque: boolean): void {
    if (state.renderVersion === this.version && opaque === this.opaque) return;
    this.version = state.renderVersion;
    this.opaque = opaque;
    const { gl } = this, { render, viewport: v, scissor } = state;
    const enable = (capability: number, on: unknown): void => { if (on) gl.enable(capability); else gl.disable(capability); };

    gl.viewport(v.x, v.y, v.width, v.height);
    gl.depthRange(v.near, v.far);
    enable(gl.SCISSOR_TEST, render[RS.scissorTestEnable]);
    if (render[RS.scissorTestEnable]) gl.scissor(scissor.x, scissor.y, Math.max(0, scissor.width), Math.max(0, scissor.height));

    enable(gl.DEPTH_TEST, render[RS.zEnable]);
    gl.depthMask(render[RS.zWriteEnable] !== 0);
    gl.depthFunc(this.comparisons[render[RS.zFunc]] ?? gl.ALWAYS);
    const bias = bitsToFloat(render[RS.depthBias]), slope = bitsToFloat(render[RS.slopeScaleDepthBias]);
    enable(gl.POLYGON_OFFSET_FILL, bias || slope);
    gl.polygonOffset(slope, bias * DEPTH_UNITS);

    // The picture is stored from its first line on, so what turns clockwise on the screen is counterclockwise here
    const cull = render[RS.cullMode];
    enable(gl.CULL_FACE, cull !== CULL_NONE);
    gl.cullFace(cull === CULL_CW ? gl.FRONT : gl.BACK);

    const mask = render[RS.colorWriteEnable];
    gl.colorMask((mask & 1) !== 0, (mask & 2) !== 0, (mask & 4) !== 0, (mask & 8) !== 0 && !opaque);
    this.applyBlend(render, opaque);
    this.applyStencil(render);
  }

  private applyBlend(render: Uint32Array, opaque: boolean): void {
    const { gl } = this;
    if (!render[RS.alphaBlendEnable]) { gl.disable(gl.BLEND); return; }
    gl.enable(gl.BLEND);
    const separate = render[RS.separateAlphaBlendEnable] !== 0;
    const factor = (value: number): number => {
      const result = this.blends[value] ?? gl.ONE;
      return !opaque ? result : result === gl.DST_ALPHA ? gl.ONE : result === gl.ONE_MINUS_DST_ALPHA ? gl.ZERO : result;
    };
    const source = factor(render[RS.srcBlend]), both = render[RS.srcBlend];
    const dest = both === 12 ? gl.ONE_MINUS_SRC_ALPHA : both === 13 ? gl.SRC_ALPHA : factor(render[RS.destBlend]);
    const op = this.blendOps[render[RS.blendOp]] ?? gl.FUNC_ADD;
    gl.blendFuncSeparate(source, dest, separate ? factor(render[RS.srcBlendAlpha]) : source, separate ? factor(render[RS.destBlendAlpha]) : dest);
    gl.blendEquationSeparate(op, separate ? this.blendOps[render[RS.blendOpAlpha]] ?? gl.FUNC_ADD : op);
    const [r, g, b, a] = colorOf(render[RS.blendFactor]);
    gl.blendColor(r, g, b, a);
  }

  private applyStencil(render: Uint32Array): void {
    const { gl } = this;
    if (!render[RS.stencilEnable]) { gl.disable(gl.STENCIL_TEST); return; }
    gl.enable(gl.STENCIL_TEST);
    gl.stencilMask(render[RS.stencilWriteMask]);
    const side = (face: number, fail: number, zFail: number, pass: number, func: number): void => {
      gl.stencilFuncSeparate(face, this.comparisons[render[func]] ?? gl.ALWAYS, render[RS.stencilRef] & 0xFF, render[RS.stencilMask]);
      const [a, b, c] = [fail, zFail, pass].map(state => this.stencilOps[render[state]] ?? gl.KEEP);
      gl.stencilOpSeparate(face, a, b, c);
    };
    const both = !render[RS.twoSidedStencilMode];
    side(both ? gl.FRONT_AND_BACK : gl.FRONT, RS.stencilFail, RS.stencilZFail, RS.stencilPass, RS.stencilFunc);
    if (!both) side(gl.BACK, RS.ccwStencilFail, RS.ccwStencilZFail, RS.ccwStencilPass, RS.ccwStencilFunc);
  }

  /** Sampler object for the states of a texture unit */
  sampler(state: DeviceState, unit: number): WebGLSampler {
    const get = (name: number): number => state.sampler(unit, name);
    const used = [SAMP.addressU, SAMP.addressV, SAMP.addressW, SAMP.magFilter, SAMP.minFilter, SAMP.mipFilter, SAMP.maxMipLevel, SAMP.maxAnisotropy].map(get);
    const key = used.join();
    const known = this.samplers.get(key);
    if (known) return known;

    const { gl } = this, sampler = gl.createSampler()!, [u, v, w, mag, min, mip, maxLevel, anisotropy] = used;
    // WebGL has no border color; the edge comes nearest to it
    const wrap = (mode: number): number => (mode === 1 ? gl.REPEAT : mode === 2 ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, wrap(u));
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, wrap(v));
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_R, wrap(w));
    gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, mag >= Filter.linear ? gl.LINEAR : gl.NEAREST);
    const smooth = min >= Filter.linear;
    gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, mip === Filter.none ? (smooth ? gl.LINEAR : gl.NEAREST)
      : mip === Filter.point ? (smooth ? gl.LINEAR_MIPMAP_NEAREST : gl.NEAREST_MIPMAP_NEAREST)
      : smooth ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_LINEAR);
    if (maxLevel && mip !== Filter.none) gl.samplerParameterf(sampler, gl.TEXTURE_MIN_LOD, maxLevel);
    if (min === Filter.anisotropic && this.anisotropy) gl.samplerParameterf(sampler, this.anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, Math.max(1, anisotropy));
    this.samplers.set(key, sampler);
    return sampler;
  }
}

/** Components of a D3DCOLOR: red, green, blue, alpha */
export function colorOf(color: number): [number, number, number, number] {
  return [((color >>> 16) & 0xFF) / 255, ((color >>> 8) & 0xFF) / 255, (color & 0xFF) / 255, (color >>> 24) / 255];
}
