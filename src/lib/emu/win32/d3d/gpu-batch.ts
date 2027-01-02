import type { Context, Picture, Surface } from '../ddraw/context';
import type { Rect } from '../ddraw/pixels';
import {
  ADDRESS_MODE, BLEND, COMPARE, CULL, FILTER_LINEAR, FOG_MODE, RENDER_STATE as RS, SHADE_FLAT, STAGE_STATE as TS, TEXTURE_OP, TRANSFORM,
} from './constants';
import type { Device } from './device';
import { blendOf, depthOf, type Shapes } from './drawing';
import type { Gpu } from './gpu';
import { buildProgram, shaderSources, type ShaderKey, type StageKey } from './gpu-shader';
import { PART, toFloat, type Vertices, type Viewport } from './vertices';

const MAX_VERTICES = 0xFFFF, MAX_INDICES = 3 * MAX_VERTICES;
const FIRST_SET = 3, MAX_SETS = 8, DEPTH_BIAS = -4;

interface Program { program: WebGLProgram; place(name: string): WebGLUniformLocation | null }
interface Current { device: Device; version: number; picture: Picture; depth: Surface | undefined; clip: Rect; sets: number; corners: number; stride: number }

/** Collects what is drawn with the same state and hands it to WebGL in one piece */
export class Batch {
  private floats = new Float32Array(1 << 16);
  private words = new Uint32Array(this.floats.buffer);
  private readonly indices = new Uint16Array(MAX_INDICES);
  private vertexCount = 0;
  private indexCount = 0;
  private current: Current | null = null;
  private readonly programs = new Map<string, Program>();
  private readonly vertexBuffer: WebGLBuffer;
  private readonly indexBuffer: WebGLBuffer;
  private readonly arrays: WebGLVertexArrayObject;
  private readonly textured: { surface: Surface; key: number | undefined }[] = [];

  constructor(private readonly gl: WebGL2RenderingContext, private readonly gpu: Gpu, private readonly ctx: Context) {
    this.vertexBuffer = gl.createBuffer();
    this.indexBuffer = gl.createBuffer();
    this.arrays = gl.createVertexArray();
  }

  add(device: Device, vertices: Vertices, viewport: Viewport, clip: Rect, { corners, list }: Shapes): void {
    if (!this.fits(device, vertices, clip, corners, list.length)) {
      this.flush();
      this.configure(device, vertices, clip, corners);
    }
    const first = this.vertexCount, { count } = vertices;
    this.store(vertices, viewport, device);
    for (let i = 0; i < list.length; i += corners) {
      let inside = true;
      for (let k = 0; k < corners; k++) inside &&= list[i + k] < count;
      if (!inside) continue;
      // WebGL takes the color of flat shading from the last vertex
      for (let k = 1; k <= corners; k++) this.indices[this.indexCount++] = first + list[i + (k % corners)];
    }
  }

  private fits(device: Device, { sets, count }: Vertices, clip: Rect, corners: number, indexCount: number): boolean {
    const { current } = this;
    return current !== null && current.device === device && current.version === device.version && current.picture === device.target.picture
      && current.depth === depthOf(device.target) && current.sets === Math.min(sets, MAX_SETS) && current.corners === corners
      && current.clip.left === clip.left && current.clip.top === clip.top && current.clip.right === clip.right && current.clip.bottom === clip.bottom
      && this.vertexCount + count <= MAX_VERTICES && this.indexCount + indexCount <= MAX_INDICES
      && !this.textured.some(({ surface, key }) => this.gpu.textures.isStale(surface, key));
  }

  /** Append vertices with their positions in the coordinates of WebGL, where the first line is at the bottom */
  private store(vertices: Vertices, viewport: Viewport, device: Device): void {
    const { stride, sets } = this.current!, { floats: from, words: fromWords } = vertices, { width, height } = device.target;
    const needed = (this.vertexCount + vertices.count) * stride;
    if (needed > this.floats.length) {
      const grown = new Float32Array(Math.max(needed, this.floats.length * 2));
      grown.set(this.floats);
      this.floats = grown;
      this.words = new Uint32Array(grown.buffer);
    }
    const { floats, words } = this, perspective = (device.renderStates.get(RS.perspective) ?? 1) !== 0;
    // The centers of pixels have whole coordinates, those of WebGL are halfway
    const left = 1 / width - 1, top = 1 / height - 1;
    const scaleX = (viewport.width / viewport.clipWidth) * (2 / width), scaleY = (-viewport.height / viewport.clipHeight) * (2 / height);
    const offsetX = (viewport.x - (viewport.clipX * viewport.width) / viewport.clipWidth) * (2 / width) + left;
    const offsetY = (viewport.y + (viewport.clipY * viewport.height) / viewport.clipHeight) * (2 / height) + top;
    const scaleZ = 2 / (viewport.maxZ - viewport.minZ);
    for (let i = 0, at = 0, to = this.vertexCount * stride; i < vertices.count; i++, at += vertices.stride, to += stride) {
      const x = from[at], y = from[at + 1], z = from[at + 2];
      let w = from[at + 3];
      if (vertices.transformed) {
        // Negative behind the viewer, as ProcessVertices leaves it
        w = perspective && w && Number.isFinite(1 / w) ? 1 / w : 1;
        floats[to] = ((x * 2) / width + left) * w;
        floats[to + 1] = ((y * 2) / height + top) * w;
        floats[to + 2] = (z * 2 - 1) * w;
      } else {
        floats[to] = x * scaleX + w * offsetX;
        floats[to + 1] = y * scaleY + w * offsetY;
        floats[to + 2] = (z - viewport.minZ * w) * scaleZ - w;
      }
      floats[to + 3] = w;
      words[to + PART.diffuse] = fromWords[at + PART.diffuse];
      words[to + PART.specular] = fromWords[at + PART.specular];
      for (let k = PART.textures; k < PART.textures + sets * 2; k++) floats[to + k] = from[at + k];
    }
    this.vertexCount += vertices.count;
  }

  flush(): void {
    const { gl, current } = this;
    this.current = null;
    if (current && this.indexCount) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.floats.subarray(0, this.vertexCount * current.stride), gl.STREAM_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.indices.subarray(0, this.indexCount), gl.STREAM_DRAW);
      gl.drawElements([gl.POINTS, gl.LINES, gl.TRIANGLES][current.corners - 1], this.indexCount, gl.UNSIGNED_SHORT, 0);
      gl.bindVertexArray(null);
    }
    this.vertexCount = this.indexCount = 0;
  }

  /** Bring the state of the device to WebGL */
  private configure(device: Device, vertices: Vertices, clip: Rect, corners: number): void {
    const { gl, gpu } = this, { target } = device, depth = depthOf(target), sets = Math.min(vertices.sets, MAX_SETS);
    const state = (id: number): number => device.renderStates.get(id) ?? 0;
    const float = (id: number): number => toFloat(state(id));
    const { keys: surfaces, bindings } = this.prepareTextures(device);
    const picture = gpu.drawOn(target, depth);
    bindings.forEach(({ texture, sampler }, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.bindSampler(i, sampler);
    });
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(clip.left, clip.top, clip.right - clip.left, clip.bottom - clip.top);

    const projection = device.matrices.get(TRANSFORM.projection);
    const key: ShaderKey = {
      sets, stages: surfaces, flat: state(RS.shadeMode) === SHADE_FLAT, specular: state(RS.specular) !== 0,
      fog: !state(RS.fogEnable) ? 'none' : state(RS.fogTableMode) ? 'table' : 'vertex', fogMode: state(RS.fogTableMode) || FOG_MODE.none,
      fogByW: projection !== undefined && projection[11] !== 0, alphaFunc: state(RS.alphaTest) ? state(RS.alphaFunc) : COMPARE.always,
    };
    const { program, place } = this.program(key);
    gl.useProgram(program);
    const color = (value: number): [number, number, number, number] => [(value >>> 16 & 0xFF) / 255, (value >>> 8 & 0xFF) / 255, (value & 0xFF) / 255, (value >>> 24) / 255];
    gl.uniform4f(place('factor'), ...color(state(RS.textureFactor)));
    gl.uniform3fv(place('fogColor'), color(state(RS.fogColor)).slice(0, 3));
    gl.uniform3f(place('fogRange'), float(RS.fogStart), float(RS.fogEnd), float(RS.fogDensity));
    gl.uniform1i(place('alphaReference'), state(RS.alphaRef) & 0xFF);
    surfaces.forEach((stage, i) => {
      if (!stage.textured) return;
      const get = (id: number): number => device.stages[i].get(id) ?? 0;
      gl.uniform1i(place(`texture${i}`), i);
      gl.uniform4f(place(`border[${i}]`), ...color(get(TS.borderColor)));
      gl.uniform2i(place(`modes[${i}]`), get(TS.addressU), get(TS.addressV));
      gl.uniform1f(place(`lodBias[${i}]`), toFloat(get(TS.mipLodBias)));
    });
    this.applyTests(device, depth);
    const stride = PART.textures + sets * 2;
    this.bindArrays(stride, sets);
    this.current = { device, version: device.version, picture, depth, clip, sets, corners, stride };
  }

  private prepareTextures(device: Device): { keys: StageKey[]; bindings: { texture: WebGLTexture; sampler: WebGLSampler }[] } {
    const { gpu } = this, keys: StageKey[] = [], useKey = (device.renderStates.get(RS.colorKey) ?? 0) !== 0;
    const bindings: { texture: WebGLTexture; sampler: WebGLSampler }[] = [];
    this.textured.length = 0;
    for (const [i, stage] of device.stages.entries()) {
      const get = (id: number): number => stage.get(id) ?? 0;
      if (get(TS.colorOp) === TEXTURE_OP.disable) break;
      const surface = this.ctx.textures.get(device.textures[i]), key = useKey ? surface?.sourceKey : undefined;
      if (surface) {
        const { texture, levels } = gpu.textures.of(surface, key);
        this.textured.push({ surface, key });
        bindings[i] = { texture, sampler: gpu.textures.sampler(stage, levels) };
      }
      keys.push({
        colorOp: get(TS.colorOp), colorArg1: get(TS.colorArg1), colorArg2: get(TS.colorArg2),
        alphaOp: get(TS.alphaOp), alphaArg1: get(TS.alphaArg1), alphaArg2: get(TS.alphaArg2), coordinates: get(TS.coordinates) & 0xFFFF,
        textured: surface !== undefined, hasAlpha: (surface?.format.a ?? 0) !== 0, keyed: key !== undefined, nearest: get(TS.magFilter) < FILTER_LINEAR,
        borderU: get(TS.addressU) === ADDRESS_MODE.border, borderV: get(TS.addressV) === ADDRESS_MODE.border,
      });
    }
    return { keys, bindings };
  }

  private program(key: ShaderKey): Program {
    const id = JSON.stringify(key);
    let found = this.programs.get(id);
    if (!found) {
      const program = buildProgram(this.gl, shaderSources(key)), places = new Map<string, WebGLUniformLocation | null>();
      found = {
        program, place: name => {
          if (!places.has(name)) places.set(name, this.gl.getUniformLocation(program, name));
          return places.get(name)!;
        },
      };
      this.programs.set(id, found);
    }
    return found;
  }

  /** Depth, stencil, culling and blending */
  private applyTests(device: Device, depth: Surface | undefined): void {
    const { gl } = this, state = (id: number): number => device.renderStates.get(id) ?? 0;
    const turn = (capability: number, on: boolean): void => { if (on) gl.enable(capability); else gl.disable(capability); };
    const comparison = (func: number): number => gl.NEVER + Math.max(COMPARE.never, Math.min(COMPARE.always, func)) - 1;
    turn(gl.DEPTH_TEST, depth !== undefined && state(RS.zEnable) !== 0);
    gl.depthFunc(comparison(state(RS.zFunc)));
    gl.depthMask(state(RS.zWrite) !== 0);
    turn(gl.POLYGON_OFFSET_FILL, state(RS.zBias) !== 0);
    gl.polygonOffset(0, state(RS.zBias) * DEPTH_BIAS);

    turn(gl.STENCIL_TEST, (depth?.format.stencil ?? 0) !== 0 && state(RS.stencilEnable) !== 0);
    const operations = [gl.KEEP, gl.KEEP, gl.ZERO, gl.REPLACE, gl.INCR, gl.DECR, gl.INVERT, gl.INCR_WRAP, gl.DECR_WRAP];
    gl.stencilFunc(comparison(state(RS.stencilFunc)), state(RS.stencilRef), state(RS.stencilMask));
    gl.stencilMask(state(RS.stencilWriteMask));
    const [fail, depthFail, pass] = [RS.stencilFail, RS.stencilZFail, RS.stencilPass].map(id => operations[state(id)] ?? gl.KEEP);
    gl.stencilOp(fail, depthFail, pass);

    // Turned clockwise for Direct3D is counterclockwise here, as the lines go the other way
    turn(gl.CULL_FACE, state(RS.cullMode) > CULL.none);
    gl.cullFace(state(RS.cullMode) === CULL.clockwise ? gl.FRONT : gl.BACK);

    turn(gl.BLEND, state(RS.alphaBlend) !== 0);
    const { source, dest } = blendOf(device), factors: Record<number, number> = {
      [BLEND.zero]: gl.ZERO, [BLEND.one]: gl.ONE, [BLEND.srcColor]: gl.SRC_COLOR, [BLEND.invSrcColor]: gl.ONE_MINUS_SRC_COLOR,
      [BLEND.srcAlpha]: gl.SRC_ALPHA, [BLEND.invSrcAlpha]: gl.ONE_MINUS_SRC_ALPHA, [BLEND.destAlpha]: gl.DST_ALPHA, [BLEND.invDestAlpha]: gl.ONE_MINUS_DST_ALPHA,
      [BLEND.destColor]: gl.DST_COLOR, [BLEND.invDestColor]: gl.ONE_MINUS_DST_COLOR, [BLEND.srcAlphaSat]: gl.SRC_ALPHA_SATURATE,
    };
    gl.blendFunc(factors[source] ?? gl.ONE, factors[dest] ?? gl.ZERO);
    gl.colorMask(true, true, true, false); // the target counts as opaque
  }

  private bindArrays(stride: number, sets: number): void {
    const { gl } = this, size = stride * 4;
    gl.bindVertexArray(this.arrays);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    for (let i = 0; i < FIRST_SET + MAX_SETS; i++) if (i < FIRST_SET + sets) gl.enableVertexAttribArray(i); else gl.disableVertexAttribArray(i);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, size, 0);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, size, PART.diffuse * 4);
    gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, size, PART.specular * 4);
    for (let i = 0; i < sets; i++) gl.vertexAttribPointer(FIRST_SET + i, 2, gl.FLOAT, false, size, (PART.textures + i * 2) * 4);
  }
}
