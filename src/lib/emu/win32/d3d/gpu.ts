import type { Emulator } from '../../emulator';
import type { Context, Picture, PictureStore, Surface } from '../ddraw/context';
import { boundsOf, contains, decoder, drawImage, intersect, isEmpty, toImageData, type Rect } from '../ddraw/pixels';
import { paletteOf } from '../ddraw/surface';
import { CLEAR } from './constants';
import { Batch } from './gpu-batch';
import { COPY_SOURCES, buildProgram } from './gpu-shader';
import { GpuTextures } from './gpu-textures';
import { unpackColor } from './lighting';

type Options = Parameters<PictureStore['copy']>[5];
const MAX_24 = 0xFFFFFF, MAX_32 = 0xFFFFFFFF, MAX_16 = 0xFFFF;

/** Draws on surfaces with WebGL2. Pictures have the first line first, so that they go to memory and back as they are. */
export class Gpu implements PictureStore {
  readonly textures: GpuTextures;
  readonly batch: Batch;
  private readonly framebuffers = new Map<Picture, Map<WebGLRenderbuffer | null, WebGLFramebuffer>>();
  private readonly depths = new Map<Surface, { buffer: WebGLRenderbuffer; framebuffer: WebGLFramebuffer }>();
  private readonly copyProgram: WebGLProgram;
  private readonly copyArrays: WebGLVertexArrayObject;

  private constructor(private readonly ctx: Context, private readonly canvas: OffscreenCanvas, private readonly gl: WebGL2RenderingContext) {
    this.textures = new GpuTextures(gl, ctx);
    this.batch = new Batch(gl, this, ctx);
    this.copyProgram = buildProgram(gl, COPY_SOURCES);
    this.copyArrays = gl.createVertexArray();
  }

  static create(ctx: Context): Gpu | null {
    if (typeof OffscreenCanvas === 'undefined') return null;
    const canvas = new OffscreenCanvas(1, 1);
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    return gl?.createVertexArray ? new Gpu(ctx, canvas, gl) : null;
  }

  /** The picture of a surface with its present contents, unless these are about to be replaced */
  private picture(surface: Surface, replaced = false): Picture {
    const { gl, ctx } = this, { width, height } = surface;
    let { picture } = surface;
    if (!picture) {
      const texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
      surface.picture = picture = { texture, width, height, newer: 'memory' };
    }
    if (picture.newer === 'memory' && !replaced) {
      const { data } = toImageData(ctx.emu.memory, surface, boundsOf(surface), paletteOf(ctx, surface));
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, picture.texture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(data.buffer));
    }
    if (picture.newer === 'memory') picture.newer = null;
    return picture;
  }

  private framebuffer(picture: Picture, depth: Surface | undefined): WebGLFramebuffer {
    const { gl } = this, buffer = depth ? this.depthBuffer(depth).buffer : null;
    let known = this.framebuffers.get(picture);
    if (!known) this.framebuffers.set(picture, known = new Map());
    let framebuffer = known.get(buffer);
    if (!framebuffer) {
      known.set(buffer, framebuffer = gl.createFramebuffer());
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, picture.texture, 0);
      if (buffer) gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, buffer);
    }
    return framebuffer;
  }

  private depthBuffer(surface: Surface): { buffer: WebGLRenderbuffer; framebuffer: WebGLFramebuffer } {
    let known = this.depths.get(surface);
    if (known) return known;
    const { gl } = this;
    this.depths.set(surface, known = { buffer: gl.createRenderbuffer(), framebuffer: gl.createFramebuffer() });
    gl.bindRenderbuffer(gl.RENDERBUFFER, known.buffer);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, surface.width, surface.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, known.framebuffer);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, known.buffer);
    return known;
  }

  /** Make a surface the target of what follows */
  drawOn(target: Surface, depth: Surface | undefined, replaced = false): Picture {
    const { gl } = this, picture = this.picture(target, replaced);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer(picture, depth));
    gl.viewport(0, 0, target.width, target.height);
    picture.newer = 'gpu';
    target.revision++;
    return picture;
  }

  clear(target: Surface, buffer: Surface | undefined, areas: Rect[], flags: number, color: number, depth: number, stencil: number): void {
    const { gl } = this;
    this.batch.flush();
    if (!areas.length) return;
    const everything = (flags & CLEAR.target) !== 0 && areas.some(area => contains(area, boundsOf(target)));
    if (flags & CLEAR.target) this.drawOn(target, buffer, everything);
    else if (buffer) gl.bindFramebuffer(gl.FRAMEBUFFER, this.depthBuffer(buffer).framebuffer);
    else return;
    const [r, g, b] = unpackColor(color);
    gl.clearColor(r, g, b, 1);
    gl.clearDepth(Math.max(0, Math.min(1, depth)));
    gl.clearStencil(stencil);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.stencilMask(0xFF);
    const mask = (flags & CLEAR.target ? gl.COLOR_BUFFER_BIT : 0) | (buffer && flags & CLEAR.depth ? gl.DEPTH_BUFFER_BIT : 0)
      | (buffer && flags & CLEAR.stencil ? gl.STENCIL_BUFFER_BIT : 0);
    this.inAreas(areas, () => gl.clear(mask));
  }

  private inAreas(areas: Rect[], action: () => void): void {
    const { gl } = this;
    gl.enable(gl.SCISSOR_TEST);
    for (const { left, top, right, bottom } of areas) {
      gl.scissor(left, top, right - left, bottom - top);
      action();
    }
    gl.disable(gl.SCISSOR_TEST);
  }

  toMemory(surface: Surface): void {
    const { picture } = surface, { gl, ctx } = this;
    if (picture?.newer !== 'gpu') return;
    this.batch.flush();
    const { width, height } = surface, data = new Uint8Array(width * height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer(picture, undefined));
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    drawImage(ctx.emu.memory, surface, boundsOf(surface), { pixels: new Uint32Array(data.buffer), width, height }, paletteOf(ctx, surface));
    picture.newer = null;
  }

  fill(surface: Surface, areas: Rect[], value: number): boolean {
    const { depth, bpp, stencil } = surface.format;
    if (depth) {
      const far = stencil ? (value & MAX_24) / MAX_24 : bpp === 16 ? (value & MAX_16) / MAX_16 : (value >>> 0) / MAX_32;
      const { gl } = this;
      this.batch.flush();
      const { framebuffer } = this.depthBuffer(surface);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.clearDepth(far);
      gl.clearStencil(stencil ? value >>> 24 : 0);
      gl.depthMask(true);
      gl.stencilMask(0xFF);
      this.inAreas(areas, () => gl.clear(gl.DEPTH_BUFFER_BIT | (stencil ? gl.STENCIL_BUFFER_BIT : 0)));
      return true;
    }
    if (!surface.picture || bpp === 8) return false;
    const rgba = decoder(surface.format, paletteOf(this.ctx, surface))(value >>> 0);
    this.clear(surface, undefined, areas, CLEAR.target, ((rgba & 0xFF) << 16) | (rgba & 0xFF00) | ((rgba >>> 16) & 0xFF), 1, 0);
    return true;
  }

  copy(dst: Surface, to: Rect, src: Surface, from: Rect, clip: Rect[], { sourceKey, destKey, mirrorX, mirrorY }: Options): boolean {
    const inGpu = (s: Surface): boolean => s.picture?.newer === 'gpu';
    if ((!inGpu(src) && !inGpu(dst)) || src === dst || dst.format.bpp === 8 || dst.format.depth || src.format.depth || destKey !== undefined) return false;
    const { gl, copyProgram } = this, areas = clip.map(area => intersect(area, intersect(to, boundsOf(dst)))).filter(area => !isEmpty(area));
    this.batch.flush();
    const held = sourceKey === undefined && src.picture && src.picture.newer !== 'memory' ? src.picture.texture : this.textures.of(src, sourceKey).texture;
    this.drawOn(dst, undefined, sourceKey === undefined && areas.some(area => contains(area, boundsOf(dst))));
    for (const capability of [gl.BLEND, gl.CULL_FACE, gl.DEPTH_TEST, gl.STENCIL_TEST]) gl.disable(capability);
    gl.colorMask(true, true, true, true);
    gl.useProgram(copyProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, held);
    gl.bindSampler(0, null);
    for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
    const place = (name: string): WebGLUniformLocation | null => gl.getUniformLocation(copyProgram, name);
    gl.uniform1i(place('source'), 0);
    gl.uniform1i(place('keyed'), sourceKey === undefined ? 0 : 1);
    gl.uniform4f(place('to'), (to.left * 2) / dst.width - 1, (to.top * 2) / dst.height - 1, (to.right * 2) / dst.width - 1, (to.bottom * 2) / dst.height - 1);
    const [left, right] = mirrorX ? [from.right, from.left] : [from.left, from.right], [top, bottom] = mirrorY ? [from.bottom, from.top] : [from.top, from.bottom];
    gl.uniform4f(place('from'), left, top, right, bottom);
    gl.bindVertexArray(this.copyArrays);
    this.inAreas(areas, () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4));
    gl.bindVertexArray(null);
    return true;
  }

  show(surface: Surface, area: Rect, to: NonNullable<Emulator['canvasCtx']>, x: number, y: number): boolean {
    const { picture, width, height } = surface, { gl, canvas } = this;
    if (picture?.newer !== 'gpu') return false;
    this.batch.flush();
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.framebuffer(picture, undefined));
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.blitFramebuffer(0, 0, width, height, 0, height, width, 0, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    const areaWidth = area.right - area.left, areaHeight = area.bottom - area.top;
    to.drawImage(canvas, area.left, area.top, areaWidth, areaHeight, x, y, areaWidth, areaHeight);
    return true;
  }

  forget(surface: Surface): void {
    const { gl } = this, { picture } = surface, depth = this.depths.get(surface);
    this.batch.flush();
    this.textures.forget(surface);
    if (picture) {
      for (const framebuffer of this.framebuffers.get(picture)?.values() ?? []) gl.deleteFramebuffer(framebuffer);
      this.framebuffers.delete(picture);
      gl.deleteTexture(picture.texture);
      surface.picture = null;
    }
    if (!depth) return;
    for (const known of this.framebuffers.values()) {
      gl.deleteFramebuffer(known.get(depth.buffer) ?? null);
      known.delete(depth.buffer);
    }
    gl.deleteFramebuffer(depth.framebuffer);
    gl.deleteRenderbuffer(depth.buffer);
    this.depths.delete(surface);
  }
}
