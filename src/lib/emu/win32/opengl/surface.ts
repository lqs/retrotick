/** The picture that OpenGL draws for one window or bitmap: colours, depths and stencil values, kept with WebGL2 */
import * as GL from './constants';
import { levelColors, type GLObjects, type Texture } from './objects';
import { depthFragmentShader, pictureVertexShader } from './shader';

const SAMPLES = 4;
export interface Program {
  program: WebGLProgram;
  uniform(name: string): WebGLUniformLocation | null;
  /** The state that its uniforms were last set from, by group */
  versions: Record<string, number>;
}
interface Uploaded { texture: WebGLTexture; version: number; paramVersion: number; palette: string; width: number; height: number; levels: number }

export class GLSurface {
  readonly canvas: OffscreenCanvas;
  readonly gl: WebGL2RenderingContext;
  width = 0;
  height = 0;
  /** The settings of WebGL that are in force, each with its arguments */
  settings = new Map<string, readonly unknown[]>();
  accumulated: Float32Array | null = null;
  private drawing!: WebGLFramebuffer;
  private resolved!: WebGLFramebuffer;
  private scratch!: WebGLFramebuffer;
  private attachments: { colors: WebGLRenderbuffer; depths: WebGLRenderbuffer; resolvedColors: WebGLTexture; resolvedDepths: WebGLTexture; scratch: WebGLTexture } | null = null;
  private colorsResolved = false;
  private programs = new Map<string, Program>();
  private textures = new WeakMap<Texture, Uploaded>();

  constructor(width: number, height: number) {
    this.canvas = new OffscreenCanvas(width, height);
    const gl = this.canvas.getContext('webgl2', { alpha: false, depth: false, antialias: false });
    if (!gl) throw new Error('WebGL2 not available');
    this.gl = gl;
    this.resize(width, height);
  }

  /** Give it another size; what is there stays, seen from the lower left corner */
  resize(width: number, height: number): void {
    const { gl } = this, old = this.attachments, oldFramebuffers = [this.drawing, this.resolved, this.scratch], oldWidth = this.width, oldHeight = this.height;
    if (old && width === oldWidth && height === oldHeight) return;
    if (old) this.resolveColors();
    this.canvas.width = width;
    this.canvas.height = height;
    this.width = width;
    this.height = height;
    this.accumulated = null;
    this.settings.clear();
    const samples = Math.min(SAMPLES, gl.getParameter(gl.MAX_SAMPLES) as number) || 0;
    const renderbuffer = (format: number): WebGLRenderbuffer => {
      const buffer = gl.createRenderbuffer()!;
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height);
      return buffer;
    };
    const texture = (format: number): WebGLTexture => {
      const made = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, made);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return made;
    };
    gl.activeTexture(gl.TEXTURE0);
    const made = this.attachments = {
      colors: renderbuffer(gl.RGBA8), depths: renderbuffer(gl.DEPTH24_STENCIL8),
      resolvedColors: texture(gl.RGBA8), resolvedDepths: texture(gl.DEPTH24_STENCIL8), scratch: texture(gl.RGBA8),
    };
    [this.drawing, this.resolved, this.scratch] = [0, 1, 2].map(() => gl.createFramebuffer()!);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scratch);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, made.scratch, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.resolved);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, made.resolvedColors, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, made.resolvedDepths, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.drawing);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, made.colors);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, made.depths);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.stencilMask(0xFF);
    gl.clearColor(0, 0, 0, 1);
    gl.clearDepth(1);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    if (old) {
      // A picture with several samples cannot be written by blitFramebuffer: the old one is drawn
      this.drawCopy(old.resolvedColors, oldWidth, oldHeight);
      for (const unused of oldFramebuffers) gl.deleteFramebuffer(unused);
      gl.deleteRenderbuffer(old.colors);
      gl.deleteRenderbuffer(old.depths);
      for (const unused of [old.resolvedColors, old.resolvedDepths, old.scratch]) gl.deleteTexture(unused);
    }
    this.colorsResolved = false;
  }

  private drawCopy(from: WebGLTexture, width: number, height: number): void {
    const { gl } = this;
    const program = this.program('copy', () => [pictureVertexShader, `#version 300 es
precision highp float; uniform sampler2D uPicture; out vec4 color; void main() { color = texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0); }`]);
    gl.useProgram(program.program);
    for (const cap of [gl.DEPTH_TEST, gl.STENCIL_TEST, gl.BLEND, gl.CULL_FACE]) gl.disable(cap);
    gl.bindTexture(gl.TEXTURE_2D, from);
    gl.viewport(0, 0, width, height);
    gl.uniform4f(program.uniform('uRect'), -1, -1, 1, 1);
    gl.uniform1f(program.uniform('uDepth'), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Change a setting of WebGL, unless it is in force already */
  set<T extends readonly unknown[]>(name: string, change: (...args: T) => void, ...args: T): void {
    const now = this.settings.get(name);
    if (now && args.every((arg, i) => arg === now[i])) return;
    this.settings.set(name, args);
    change(...args);
  }
  enable(cap: number, on: boolean): void {
    this.set(`cap${cap}`, (wanted: boolean) => { if (wanted) this.gl.enable(cap); else this.gl.disable(cap); }, on);
  }

  /** To be called whenever something is drawn */
  touched(): void { this.colorsResolved = false; }

  private blit(mask: number): void {
    const { gl, width, height } = this;
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.drawing);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.resolved);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, mask, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.drawing);
    this.settings.clear();
  }
  private resolveColors(): void {
    if (this.colorsResolved) return;
    this.blit(this.gl.COLOR_BUFFER_BIT);
    this.colorsResolved = true;
  }

  /** Bring the picture to the canvas */
  show(): void {
    const { gl, width, height } = this;
    this.resolveColors();
    this.settings.clear();
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.resolved);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.drawing);
  }

  /** Colours as RGBA bytes, the lowest line first; zeros outside the picture */
  readColors(x: number, y: number, width: number, height: number): Uint8Array {
    this.resolveColors();
    return this.read(this.resolved, x, y, width, height);
  }
  private read(from: WebGLFramebuffer, x: number, y: number, width: number, height: number): Uint8Array {
    const { gl } = this, out = new Uint8Array(width * height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, from);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
    gl.readPixels(x, y, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.drawing);
    return out;
  }

  readDepths(x: number, y: number, width: number, height: number): Float32Array {
    const { gl } = this, { resolvedDepths } = this.attachments!;
    this.blit(gl.DEPTH_BUFFER_BIT);
    const program = this.program('depths', () => [pictureVertexShader, depthFragmentShader]);
    this.prepareScratch(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, resolvedDepths);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const bytes = this.read(this.scratch, x, y, width, height);
    return Float32Array.from({ length: width * height }, (_, i) => (bytes[i * 4] | bytes[i * 4 + 1] << 8 | bytes[i * 4 + 2] << 16) / 0xFFFFFF);
  }
  private prepareScratch(program: Program): void {
    const { gl } = this;
    this.settings.clear();
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scratch);
    gl.useProgram(program.program);
    for (const cap of [gl.DEPTH_TEST, gl.STENCIL_TEST, gl.BLEND, gl.CULL_FACE, gl.SCISSOR_TEST]) gl.disable(cap);
    gl.colorMask(true, true, true, true);
    gl.viewport(0, 0, this.width, this.height);
    gl.uniform4f(program.uniform('uRect'), -1, -1, 1, 1);
    gl.uniform1f(program.uniform('uDepth'), 0);
  }

  /** Stencil values cannot be read: each bit is tested by itself, and those that are set add up to a colour */
  readStencil(x: number, y: number, width: number, height: number): Float32Array {
    const { gl } = this, { resolvedDepths } = this.attachments!;
    this.blit(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    const program = this.program('bit', () => [pictureVertexShader, '#version 300 es\nprecision highp float; uniform float uValue; out vec4 color; void main() { color = vec4(uValue); }']);
    this.prepareScratch(program);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, resolvedDepths, 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.STENCIL_TEST);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    for (let bit = 1; bit < 0x100; bit <<= 1) {
      gl.stencilFunc(gl.EQUAL, bit, bit);
      gl.uniform1f(program.uniform('uValue'), bit / 255);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, null, 0);
    const bytes = this.read(this.scratch, x, y, width, height);
    return Float32Array.from({ length: width * height }, (_, i) => bytes[i * 4]);
  }

  program(key: string, sources: () => [vertex: string, fragment: string]): Program {
    const known = this.programs.get(key);
    if (known) return known;
    const { gl } = this, program = gl.createProgram()!, [vertex, fragment] = sources();
    const shaders = ([[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const).map(([type, source]) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      return shader;
    });
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      console.error('[GL] shader:', gl.getProgramInfoLog(program), ...shaders.map(shader => gl.getShaderInfoLog(shader)));
    }
    for (const shader of shaders) gl.deleteShader(shader);
    const locations = new Map<string, WebGLUniformLocation | null>();
    const made: Program = {
      program, versions: {},
      uniform: name => {
        let at = locations.get(name);
        if (at === undefined) locations.set(name, at = gl.getUniformLocation(program, name));
        return at;
      },
    };
    this.programs.set(key, made);
    return made;
  }

  /** Bind a texture to a unit of WebGL, with its latest picture and parameters */
  bindTexture(unit: number, texture: Texture, objects: GLObjects, sharedPalette: boolean): void {
    const { gl } = this, palette = sharedPalette ? objects.sharedPalette : texture.palette, base = texture.levels.get(0)!;
    const paletteId = base.indices ? palette?.id ?? '' : '';
    let uploaded = this.textures.get(texture);
    gl.activeTexture(gl.TEXTURE0 + unit);
    const mipmapped = texture.params.minFilter !== GL.NEAREST && texture.params.minFilter !== GL.LINEAR;
    if (!uploaded || uploaded.version !== texture.version || uploaded.palette !== paletteId || (mipmapped && uploaded.levels < 2 && texture.levels.size > 1)) {
      const levels = mipmapped ? [...texture.levels.keys()].sort((a, b) => a - b) : [0];
      const first = levelColors(base, palette);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      if (!uploaded) this.textures.set(texture, uploaded = { texture: gl.createTexture()!, version: 0, paramVersion: -1, palette: '', width: 0, height: 0, levels: 0 });
      gl.bindTexture(gl.TEXTURE_2D, uploaded.texture);
      const sameSize = uploaded.width === first.width && uploaded.height === first.height && uploaded.levels === levels.length;
      for (const level of levels) {
        const { width, height, colors } = level ? levelColors(texture.levels.get(level)!, palette) : first;
        if (sameSize) gl.texSubImage2D(gl.TEXTURE_2D, level, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, colors);
        else gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, colors);
      }
      Object.assign(uploaded, { version: texture.version, palette: paletteId, width: first.width, height: first.height, levels: levels.length });
      uploaded.paramVersion = -1;
    } else gl.bindTexture(gl.TEXTURE_2D, uploaded.texture);
    if (uploaded.paramVersion === texture.paramVersion) return;
    uploaded.paramVersion = texture.paramVersion;
    const { minFilter, magFilter, wrapS, wrapT } = texture.params, wrap = (mode: number): number => (mode === GL.REPEAT ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, magFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap(wrapS));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap(wrapT));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, mipmapped ? uploaded.levels - 1 : 0);
  }

  /** Free the copy of a texture that was deleted */
  forget(texture: Texture): void {
    const uploaded = this.textures.get(texture);
    if (!uploaded) return;
    this.gl.deleteTexture(uploaded.texture);
    this.textures.delete(texture);
  }
  /** Free everything */
  isDisposed = false;
  dispose(): void {
    this.isDisposed = true;
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
