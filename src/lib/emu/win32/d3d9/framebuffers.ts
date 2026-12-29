import { D3DCLEAR_STENCIL, D3DCLEAR_TARGET, D3DCLEAR_ZBUFFER, D3DFMT } from './constants';
import type { Rectangle } from './device-state';
import { colorOf } from './gl-state';
import { pitchOf } from './formats';
import type { GL, Surface } from './resources';

/** Framebuffer objects for surfaces, and what is done with whole surfaces */
export class Framebuffers {
  private readonly cache = new Map<string, WebGLFramebuffer>();
  private readonly ids = new WeakMap<Surface, number>();
  private nextId = 1;
  private bound = '';

  constructor(private readonly gl: GL, private readonly s3tc: WEBGL_compressed_texture_s3tc | null) {}

  private id(surface: Surface | null): number {
    if (!surface) return 0;
    let id = this.ids.get(surface);
    if (!id) this.ids.set(surface, id = this.nextId++);
    return id;
  }

  /** The framebuffer for a set of targets, bound for drawing */
  bind(targets: (Surface | null)[], depth: Surface | null, point: number = this.gl.FRAMEBUFFER): void {
    const { gl } = this, key = `${targets.map(t => this.id(t)).join()}/${this.id(depth)}`;
    if (point === gl.FRAMEBUFFER && this.bound === key) return;
    let framebuffer = this.cache.get(key);
    const isNew = !framebuffer;
    framebuffer ??= gl.createFramebuffer()!;
    gl.bindFramebuffer(point, framebuffer);
    this.bound = point === gl.FRAMEBUFFER ? key : '';
    if (!isNew) return;
    this.cache.set(key, framebuffer);
    targets.forEach((surface, i) => { if (surface) this.attach(point, gl.COLOR_ATTACHMENT0 + i, surface); });
    const size = targets.find(t => t)?.level ?? depth?.level;
    if (depth && size) gl.framebufferRenderbuffer(point, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, this.depthBuffer(depth, size));
    if (point !== gl.READ_FRAMEBUFFER) gl.drawBuffers(targets.map((surface, i) => (surface ? gl.COLOR_ATTACHMENT0 + i : gl.NONE)));
    const status = gl.checkFramebufferStatus(point);
    if (status !== gl.FRAMEBUFFER_COMPLETE) console.warn(`[D3D9] framebuffer not complete: 0x${status.toString(16)}`);
  }

  private attach(point: number, attachment: number, { texture, face, index }: Surface): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0);
    const object = texture.bind(gl, this.s3tc);
    gl.framebufferTexture2D(point, attachment, texture.description.kind === 'cube' ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + face : gl.TEXTURE_2D, object, index);
  }

  /** WebGL wants depth buffers of the size of the target, where Direct3D also takes larger ones: each size gets its own */
  private depthBuffer({ texture }: Surface, { width, height }: { width: number; height: number }): WebGLRenderbuffer {
    const { gl } = this, key = `${width}x${height}`;
    let buffer = texture.renderbuffers.get(key);
    if (!buffer) {
      texture.renderbuffers.set(key, buffer = gl.createRenderbuffer()!);
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, width, height);
    }
    return buffer;
  }

  /** Forget the framebuffers of a surface that is deleted */
  forget(surface: Surface): void {
    const id = String(this.ids.get(surface) ?? '');
    if (!id) return;
    for (const [key, framebuffer] of this.cache) {
      if (!key.split(/[,/]/).includes(id)) continue;
      this.gl.deleteFramebuffer(framebuffer);
      this.cache.delete(key);
      if (this.bound === key) this.bound = '';
    }
  }

  /** Clear parts of the bound framebuffer; changes masks and the scissor */
  clear(areas: Rectangle[], flags: number, color: number, z: number, stencil: number, opaque: boolean): void {
    const { gl } = this;
    let bits = 0;
    if (flags & D3DCLEAR_TARGET) {
      const [r, g, b, a] = colorOf(color);
      gl.colorMask(true, true, true, true);
      gl.clearColor(r, g, b, opaque ? 1 : a);
      bits |= gl.COLOR_BUFFER_BIT;
    }
    if (flags & D3DCLEAR_ZBUFFER) { gl.depthMask(true); gl.clearDepth(z); bits |= gl.DEPTH_BUFFER_BIT; }
    if (flags & D3DCLEAR_STENCIL) { gl.stencilMask(0xFF); gl.clearStencil(stencil & 0xFF); bits |= gl.STENCIL_BUFFER_BIT; }
    gl.enable(gl.SCISSOR_TEST);
    for (const { x, y, width, height } of areas) {
      if (width <= 0 || height <= 0) continue;
      gl.scissor(x, y, width, height);
      gl.clear(bits);
    }
  }

  /** Copy between surfaces with stretching; `to` = null copies to the canvas */
  copy(from: Surface, source: Rectangle, to: Surface | null, dest: Rectangle, smooth: boolean): void {
    const { gl } = this;
    if (from.texture.changed) { gl.activeTexture(gl.TEXTURE0); from.texture.bind(gl, this.s3tc); }
    this.bind([from], null, gl.READ_FRAMEBUFFER);
    if (to) this.bind([to], null, gl.DRAW_FRAMEBUFFER);
    else gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    this.bound = '';
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    // The canvas counts its lines from the bottom
    const [y0, y1] = to ? [dest.y, dest.y + dest.height] : [dest.y + dest.height, dest.y];
    gl.blitFramebuffer(source.x, source.y, source.x + source.width, source.y + source.height, dest.x, y0, dest.x + dest.width, y1, gl.COLOR_BUFFER_BIT, smooth ? gl.LINEAR : gl.NEAREST);
    if (to) to.texture.rendered = true;
  }

  /** Read a surface that was drawn to back into its memory */
  read(surface: Surface): void {
    const { gl } = this, { texture, level } = surface, { width, height } = level, { format: name } = texture.description;
    if (texture.isDepth) return;
    this.bind([surface], null);
    const pixels = new Uint8Array(width * height * 4);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const data = texture.contents(level), pitch = pitchOf(texture.format, width);
    if (name === D3DFMT.R5G6B5) {
      const out = new DataView(data.buffer, data.byteOffset);
      for (let y = 0, from = 0; y < height; y++) for (let x = 0; x < width; x++, from += 4) {
        out.setUint16(y * pitch + x * 2, ((pixels[from] >> 3) << 11) | ((pixels[from + 1] >> 2) << 5) | (pixels[from + 2] >> 3), true);
      }
    } else if (texture.format.bytes === 4) {
      const swap = name === D3DFMT.A8R8G8B8 || name === D3DFMT.X8R8G8B8;
      for (let i = 0; i < pixels.length; i += 4) {
        data[i] = pixels[swap ? i + 2 : i]; data[i + 1] = pixels[i + 1]; data[i + 2] = pixels[swap ? i : i + 2]; data[i + 3] = pixels[i + 3];
      }
    }
  }
}
