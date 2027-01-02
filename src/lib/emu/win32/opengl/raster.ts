/** Pictures: glRasterPos, glDrawPixels, glBitmap, glCopyPixels, reading the picture and the accumulation buffer */
import * as GL from './constants';
import type { Hits } from './hits';
import { eyeNormal, litColor, textureCoordinates } from './lighting';
import { transform } from './matrix';
import type { Pipeline } from './pipeline';
import { readColors, readValues, transferredColors, transferValues } from './pixels';
import { PICTURE_BITS, PICTURE_COLORS, PICTURE_DEPTHS, pictureFragmentShader, pictureVertexShader } from './shader';
import type { GLState, PixelStore } from './state';

const STENCIL_BITS = 8;

export class Raster {
  private textures = new WeakMap<object, WebGLTexture>();
  constructor(private state: GLState, private pipeline: Pipeline, private hits: Hits) {}

  position(x: number, y: number, z: number, w: number): void {
    const { state } = this, { current, viewport, transform: { clipPlanes } } = state.attributes, object = [x, y, z, w], eye = transform(state.modelview.top, object);
    const [cx, cy, cz, cw] = transform(state.projection.top, eye);
    const inside = cw > 0 && [cx, cy, cz].every(v => Math.abs(v) <= cw)
      && clipPlanes.every((plane, i) => !state.caps.has(GL.CLIP_PLANE0 + i) || plane.reduce((sum, factor, c) => sum + factor * eye[c], 0) >= 0);
    if (!inside) { current.raster = { ...current.raster, valid: false }; return; }
    const normal = eyeNormal(state, current.normal);
    current.raster = {
      valid: true, window: [viewport.x + (cx / cw + 1) * viewport.width / 2, viewport.y + (cy / cw + 1) * viewport.height / 2, viewport.near + (cz / cw + 1) * (viewport.far - viewport.near) / 2, cw],
      color: litColor(state, eye, normal, current.color), texCoord: textureCoordinates(state, 0, object, eye, normal, current.texCoord[0]), distance: Math.abs(eye[2]),
    };
  }
  /** glWindowPos: straight in the window */
  windowPosition(x: number, y: number, z: number): void {
    const { current, viewport: { near, far } } = this.state.attributes;
    current.raster = { valid: true, window: [x, y, near + Math.min(1, Math.max(0, z)) * (far - near), 1], color: [...current.color], texCoord: [...current.texCoord[0]], distance: 0 };
  }

  /** Put a picture at a place in the window. `values`: RGBA bytes, or depths */
  private draw(kind: number, width: number, height: number, values: Uint8Array | Float32Array, [x, y, z]: number[], zoomX: number, zoomY: number, prepare?: (program: { uniform(name: string): WebGLUniformLocation | null }, draw: () => void) => void): void {
    const { pipeline, state: { attributes: a, caps } } = this, { surface } = pipeline, { gl } = surface;
    if (!width || !height) return;
    pipeline.flush();
    const fog = !prepare && caps.has(GL.FOG) ? a.fog.mode : 0, alphaFunc = prepare || !caps.has(GL.ALPHA_TEST) ? GL.ALWAYS : a.colorBuffer.alphaFunc;
    const program = surface.program(`picture ${kind} ${fog} ${alphaFunc}`, () => [pictureVertexShader, pictureFragmentShader(kind, fog, alphaFunc)]), at = program.uniform;
    pipeline.applySettings();
    for (const cap of [gl.CULL_FACE, gl.POLYGON_OFFSET_FILL]) surface.enable(cap, false);
    surface.set('viewport', (...box: [number, number, number, number]) => gl.viewport(...box), 0, 0, surface.width, surface.height);
    surface.set('depthRange', (near: number, far: number) => gl.depthRange(near, far), 0, 1);
    let texture = this.textures.get(surface);
    gl.activeTexture(gl.TEXTURE0);
    if (!texture) this.textures.set(surface, texture = gl.createTexture()!);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    if (values instanceof Float32Array) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, width, height, 0, gl.RED, gl.FLOAT, values);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, values);
    gl.useProgram(program.program);
    const toX = (v: number): number => v / surface.width * 2 - 1, toY = (v: number): number => v / surface.height * 2 - 1;
    gl.uniform4f(at('uRect'), toX(x), toY(y), toX(x + width * zoomX), toY(y + height * zoomY));
    gl.uniform1f(at('uDepth'), z * 2 - 1);
    gl.uniform4fv(at('uColor'), a.current.raster.color);
    gl.uniform1i(at('uBit'), 0xFF);
    gl.uniform1f(at('uDistance'), a.current.raster.distance);
    gl.uniform1f(at('uAlphaRef'), Math.round(a.colorBuffer.alphaRef * 255));
    gl.uniform3f(at('uFog'), a.fog.density, a.fog.end, 1 / (a.fog.end - a.fog.start || 1e-6));
    gl.uniform3f(at('uFogColor'), a.fog.color[0], a.fog.color[1], a.fog.color[2]);
    gl.bindVertexArray(null);
    const draw = (): void => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (prepare) prepare(program, draw); else draw();
    surface.touched();
  }

  /** Stencil values go in bit by bit */
  private drawStencil(width: number, height: number, values: Float32Array): void {
    const { pipeline: { surface }, state: { attributes: { current: { raster }, pixelMode: { zoomX, zoomY }, stencil } } } = this, { gl } = surface;
    const bytes = new Uint8Array(width * height * 4);
    values.forEach((value, i) => { bytes[i * 4] = value; });
    this.draw(PICTURE_BITS, width, height, bytes, raster.window, zoomX, zoomY, (program, draw) => {
      for (const cap of [gl.DEPTH_TEST, gl.BLEND]) gl.disable(cap);
      gl.enable(gl.STENCIL_TEST);
      gl.colorMask(false, false, false, false);
      gl.depthMask(false);
      gl.stencilOp(gl.REPLACE, gl.REPLACE, gl.REPLACE);
      for (let bit = 0; bit < STENCIL_BITS; bit++) {
        gl.stencilMask(stencil.writeMask & 1 << bit);
        for (const set of [false, true]) { // first clear the bit everywhere, then set it where it belongs
          gl.stencilFunc(gl.ALWAYS, set ? 0xFF : 0, 0xFF);
          gl.uniform1i(program.uniform('uBit'), set ? 1 << bit : 0xFF);
          draw();
        }
      }
      surface.settings.clear();
    });
  }

  drawPixels(width: number, height: number, format: number, type: number, data: Uint8Array, store: PixelStore): boolean {
    const { state: { attributes: { current: { raster }, pixelMode }, pixelMaps }, hits } = this;
    if (this.state.renderMode !== GL.RENDER) { hits.raster(GL.DRAW_PIXEL_TOKEN, raster); return true; }
    if (format === GL.STENCIL_INDEX || format === GL.DEPTH_COMPONENT) {
      const values = readValues(data, store, width, height, format, type);
      if (values && raster.valid) this.drawValues(format, width, height, transferValues(values, format, pixelMode, pixelMaps));
      return !!values;
    }
    const colors = readColors(data, store, width, height, format, type, pixelMode, pixelMaps);
    if (colors && raster.valid) this.draw(PICTURE_COLORS, width, height, new Uint8Array(colors.buffer), raster.window, pixelMode.zoomX, pixelMode.zoomY);
    return !!colors;
  }
  private drawValues(format: number, width: number, height: number, values: Float32Array): void {
    const { current: { raster }, pixelMode: { zoomX, zoomY } } = this.state.attributes;
    if (format === GL.STENCIL_INDEX) this.drawStencil(width, height, values);
    else this.draw(PICTURE_DEPTHS, width, height, values, raster.window, zoomX, zoomY);
  }

  bitmap(width: number, height: number, originX: number, originY: number, moveX: number, moveY: number, data: Uint8Array | null, store: PixelStore): void {
    const { state: { attributes: { current }, renderMode }, hits } = this, { raster } = current;
    if (renderMode !== GL.RENDER) hits.raster(GL.BITMAP_TOKEN, raster);
    else if (raster.valid && data && width && height) {
      const bits = readValues(data, store, width, height, GL.COLOR_INDEX, GL.BITMAP)!, bytes = new Uint8Array(width * height * 4);
      bits.forEach((bit, i) => { bytes[i * 4] = bit * 255; });
      const [x, y, z] = raster.window;
      this.draw(PICTURE_BITS, width, height, bytes, [Math.floor(x - originX), Math.floor(y - originY), z], 1, 1);
    }
    const [x, y, z, w] = raster.window;
    if (raster.valid) current.raster = { ...raster, window: [x + moveX, y + moveY, z, w] };
  }

  copyPixels(x: number, y: number, width: number, height: number, type: number): void {
    const { state: { attributes: { current: { raster }, pixelMode }, pixelMaps, renderMode }, hits, pipeline } = this;
    if (renderMode !== GL.RENDER) { hits.raster(GL.COPY_PIXEL_TOKEN, raster); return; }
    if (!raster.valid || !width || !height) return;
    const format = type === GL.DEPTH ? GL.DEPTH_COMPONENT : GL.STENCIL_INDEX;
    if (type !== GL.COLOR) { this.drawValues(format, width, height, this.read(x, y, width, height, format)); return; }
    pipeline.flush();
    const colors = Uint8Array.from(transferredColors(pipeline.surface.readColors(x, y, width, height), pixelMode, pixelMaps), value => Math.round(Math.min(1, Math.max(0, value)) * 255));
    this.draw(PICTURE_COLORS, width, height, colors, raster.window, pixelMode.zoomX, pixelMode.zoomY);
  }

  /** Part of the picture after glPixelTransfer: four values for each pixel, or one for depths and stencil values */
  read(x: number, y: number, width: number, height: number, format: number): Float32Array {
    const { pipeline, state: { attributes: { pixelMode }, pixelMaps } } = this, { surface } = pipeline;
    pipeline.flush();
    if (format === GL.DEPTH_COMPONENT || format === GL.STENCIL_INDEX) {
      return transferValues(format === GL.STENCIL_INDEX ? surface.readStencil(x, y, width, height) : surface.readDepths(x, y, width, height), format, pixelMode, pixelMaps);
    }
    return transferredColors(surface.readColors(x, y, width, height), pixelMode, pixelMaps);
  }

  accumulate(operation: number, value: number): void {
    const { pipeline, state: { attributes: { scissor, colorBuffer: { mask } }, caps } } = this, { surface } = pipeline, { width, height } = surface;
    const sum = surface.accumulated ??= new Float32Array(width * height * 4);
    const box = caps.has(GL.SCISSOR_TEST) ? scissor : { x: 0, y: 0, width, height };
    const left = Math.max(0, box.x), bottom = Math.max(0, box.y), right = Math.min(width, box.x + box.width), top = Math.min(height, box.y + box.height);
    if (right <= left || top <= bottom) return;
    pipeline.flush();
    const colors = operation === GL.MULT || operation === GL.ADD ? null : surface.readColors(left, bottom, right - left, top - bottom);
    for (let y = bottom, i = 0; y < top; y++) {
      for (let at = (y * width + left) * 4, end = at + (right - left) * 4; at < end; at++, i++) {
        if (operation === GL.ACCUM) sum[at] += colors![i] / 255 * value;
        else if (operation === GL.LOAD) sum[at] = colors![i] / 255 * value;
        else if (operation === GL.ADD) sum[at] += value;
        else if (operation === GL.MULT) sum[at] *= value;
        else if (mask[i & 3]) colors![i] = Math.round(Math.min(1, Math.max(0, sum[at] * value)) * 255);
      }
    }
    if (operation === GL.RETURN) this.putBack(left, bottom, right - left, top - bottom, colors!);
  }
  /** Colours go into the picture as they are: nothing but the scissor test counts */
  private putBack(x: number, y: number, width: number, height: number, colors: Uint8Array): void {
    const { gl } = this.pipeline.surface;
    this.draw(PICTURE_COLORS, width, height, colors, [x, y, 0], 1, 1, (_, draw) => {
      for (const cap of [gl.DEPTH_TEST, gl.STENCIL_TEST, gl.BLEND]) gl.disable(cap);
      draw();
      this.pipeline.surface.settings.clear();
    });
  }
  clearAccumulated(): void {
    const { pipeline: { surface }, state: { attributes: { accum: { clear }, scissor: s }, caps } } = this, { width, height } = surface;
    const sum = surface.accumulated ??= new Float32Array(width * height * 4), limited = caps.has(GL.SCISSOR_TEST);
    for (let i = 0; i < sum.length; i++) {
      const x = (i >> 2) % width, y = Math.floor((i >> 2) / width);
      if (!limited || (x >= s.x && x < s.x + s.width && y >= s.y && y < s.y + s.height)) sum[i] = clear[i & 3];
    }
  }
}
