import type { Emulator } from '../../emulator';
import { D3DFMT, RS } from './constants';
import { SAMPLERS, STREAMS, type DeviceState, type Rectangle } from './device-state';
import { Framebuffers } from './framebuffers';
import { GlState } from './gl-state';
import { Programs, type Program } from './programs';
import type { GL, Surface } from './resources';
import { attributeFormat, elementsOfFvf, type VertexElement } from './vertex-format';

/** D3DPRIMITIVETYPE: vertices of `count` primitives */
const VERTEX_COUNTS: Record<number, (count: number) => number> = { 1: n => n, 2: n => n * 2, 3: n => n + 1, 4: n => n * 3, 5: n => n + 2, 6: n => n + 2 };
export const vertexCount = (primitive: number, count: number): number => VERTEX_COUNTS[primitive]?.(count) ?? 0;

const MAX_ATTRIBUTES = 16;
/** An attribute that moves on after so many instances stays the same for a whole drawing */
const CONSTANT_DIVISOR = 1 << 20;

export interface IndexSource { size: 2 | 4; offset: number; data?: Uint8Array }

/** Draws with WebGL2 what a Direct3D 9 device is told to draw */
export class Renderer {
  readonly canvas: OffscreenCanvas;
  readonly gl: GL;
  readonly framebuffers: Framebuffers;
  readonly s3tc: WEBGL_compressed_texture_s3tc | null;
  private readonly glState: GlState;
  private readonly programs: Programs;
  private enabled = 0;
  private samplersOf = 0;
  private readonly streamed: { vertices: WebGLBuffer; indices: WebGLBuffer };
  private readonly fvfElements = new Map<number, VertexElement[]>();
  readonly targets: (Surface | null)[] = [null, null, null, null];
  depth: Surface | null = null;

  constructor(private readonly emu: Emulator, width: number, height: number) {
    this.canvas = new OffscreenCanvas(width, height);
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    for (const name of ['EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'OES_texture_float_linear']) gl.getExtension(name);
    this.s3tc = gl.getExtension('WEBGL_compressed_texture_s3tc');
    this.framebuffers = new Framebuffers(gl, this.s3tc);
    this.glState = new GlState(gl);
    this.programs = new Programs(gl);
    this.streamed = { vertices: gl.createBuffer()!, indices: gl.createBuffer()! };
  }

  private bindTargets(): void {
    const { gl } = this;
    for (const surface of this.targets) if (surface?.texture.changed) { gl.activeTexture(gl.TEXTURE0); surface.texture.bind(gl, this.s3tc); }
    this.framebuffers.bind(this.targets, this.depth);
  }
  private get opaqueTarget(): boolean { return this.targets[0]?.texture.format.opaque === true; }
  private noteDrawing(): void { for (const surface of this.targets) if (surface) surface.texture.rendered = true; }

  clear(state: DeviceState, areas: Rectangle[], flags: number, color: number, z: number, stencil: number): void {
    const { viewport, scissor } = state;
    const limits: Rectangle[] = state.render[RS.scissorTestEnable] ? [viewport, scissor] : [viewport];
    const cut = areas.map(area => limits.reduce((a, b) => {
      const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
      return { x, y, width: Math.min(a.x + a.width, b.x + b.width) - x, height: Math.min(a.y + a.height, b.y + b.height) - y };
    }, area));
    this.bindTargets();
    this.framebuffers.clear(cut, flags, color, z, stencil, this.opaqueTarget);
    this.glState.invalidate();
    this.noteDrawing();
  }

  copy(from: Surface, source: Rectangle, to: Surface | null, dest: Rectangle, smooth: boolean): void {
    this.framebuffers.copy(from, source, to, dest, smooth);
    this.glState.invalidate();
  }

  fill(surface: Surface, area: Rectangle, color: number): void {
    this.framebuffers.bind([surface], null);
    this.framebuffers.clear([area], 1, color, 1, 0, surface.texture.format.opaque === true);
    surface.texture.rendered = true;
    this.glState.invalidate();
  }

  elementsOf(state: DeviceState): VertexElement[] {
    if (state.layout) return state.layout.elements;
    let elements = this.fvfElements.get(state.fvf);
    if (!elements) this.fvfElements.set(state.fvf, elements = elementsOfFvf(state.fvf));
    return elements;
  }

  /** Draw `count` vertices, from the streams or from `own` memory of the program */
  draw(state: DeviceState, primitive: number, first: number, count: number, index?: IndexSource, own?: { data: Uint8Array; stride: number }): void {
    const { gl } = this, mode = [0, gl.POINTS, gl.LINES, gl.LINE_STRIP, gl.TRIANGLES, gl.TRIANGLE_STRIP, gl.TRIANGLE_FAN][primitive];
    if (mode === undefined || count <= 0) return;
    const elements = this.elementsOf(state);
    this.bindTargets();
    this.bindTextures(state);
    const program = this.programs.use(state, elements);
    if (!program) return;
    this.glState.apply(state, this.opaqueTarget);
    if (own) { gl.bindBuffer(gl.ARRAY_BUFFER, this.streamed.vertices); gl.bufferData(gl.ARRAY_BUFFER, own.data, gl.STREAM_DRAW); }
    if (!this.bindAttributes(state, program, elements, index ? first : 0, own?.stride)) return;
    if (index) {
      if (index.data) { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.streamed.indices); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index.data, gl.STREAM_DRAW); }
      else state.indices!.bind(gl, this.emu);
      gl.drawElements(mode, count, index.size === 4 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, index.offset);
    } else gl.drawArrays(mode, first, count);
    this.noteDrawing();
  }

  private bindTextures(state: DeviceState): void {
    const { gl } = this, isNew = this.samplersOf !== state.samplerVersion;
    this.samplersOf = state.samplerVersion;
    for (let i = 0; i < SAMPLERS; i++) {
      const texture = state.textures[i];
      if (!texture || !(isNew || texture.changed)) continue;
      gl.activeTexture(gl.TEXTURE0 + i);
      texture.bind(gl, this.s3tc);
      if (isNew) gl.bindSampler(i, this.glState.sampler(state, i));
    }
    if (isNew) {
      for (let i = 0; i < SAMPLERS; i++) if (!state.textures[i]) {
        gl.activeTexture(gl.TEXTURE0 + i);
        for (const target of [gl.TEXTURE_2D, gl.TEXTURE_CUBE_MAP, gl.TEXTURE_3D]) gl.bindTexture(target, null);
      }
    }
    // Everything else that binds textures uses the first unit
    if (state.textures[0]) { gl.activeTexture(gl.TEXTURE0); state.textures[0].bind(gl, this.s3tc); }
  }

  private bindAttributes(state: DeviceState, { vertex }: Program, elements: VertexElement[], baseVertex: number, ownStride?: number): boolean {
    const { gl } = this;
    let used = 0, bound = -1;
    for (const { register, usage, usageIndex } of vertex.inputs) {
      const element = elements.find(e => e.usage === usage && e.usageIndex === usageIndex);
      if (!element || element.stream >= STREAMS) continue;
      const stream = state.streams[element.stream], stride = ownStride ?? stream.stride;
      if (ownStride === undefined) {
        if (!stream.buffer) continue;
        if (bound !== element.stream) stream.buffer.bind(gl, this.emu);
        bound = element.stream;
      }
      const [size, type, normalized] = attributeFormat(gl, element.type);
      const offset = (ownStride === undefined ? stream.offset : 0) + element.offset + baseVertex * stride;
      if (offset < 0) return false;
      used |= 1 << register;
      gl.vertexAttribPointer(register, size, type, normalized, stride, offset);
      gl.vertexAttribDivisor(register, stride ? 0 : CONSTANT_DIVISOR);
    }
    for (let i = 0; i < MAX_ATTRIBUTES; i++) {
      const bit = 1 << i;
      if ((used ^ this.enabled) & bit) { if (used & bit) gl.enableVertexAttribArray(i); else gl.disableVertexAttribArray(i); }
    }
    this.enabled = used;
    return used !== 0;
  }

  /** Put the back buffer on the canvas of the window */
  show(back: Surface, source: Rectangle, dest: Rectangle | null): void {
    const { emu, canvas } = this, { width, height } = back.level;
    if (!emu.canvasCtx || !emu.canvas) return;
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    this.copy(back, { x: 0, y: 0, width, height }, null, { x: 0, y: 0, width, height }, false);
    const to = dest ?? { x: 0, y: 0, width: emu.canvas.width, height: emu.canvas.height };
    emu.canvasCtx.drawImage(canvas, source.x, source.y, source.width, source.height, to.x, to.y, to.width, to.height);
    emu.screenDirty = true;
  }
}

export const indexSize = (format: number): 2 | 4 => (format === D3DFMT.INDEX32 ? 4 : 2);
