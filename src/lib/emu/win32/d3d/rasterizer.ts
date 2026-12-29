import type { Emulator } from '../../emulator';
import type { PixelBuffer, PixelFormat, Rect } from '../ddraw/pixels';
import { ADDRESS_MODE, BLEND, COMPARE, CULL, TEXTURE_ARG, TEXTURE_OP } from './constants';

/** Screen position, reciprocal of w, colors from 0 to 255 and texture coordinates */
export interface Vertex {
  x: number; y: number; z: number; rhw: number;
  r: number; g: number; b: number; a: number;
  sr: number; sg: number; sb: number; fog: number;
  u: number; v: number;
}

/** A texture as RGBA in canvas byte order; `keyed` marks the texels of the color key */
export interface Texels { width: number; height: number; colors: Uint32Array; keyed: Uint8Array | null; hasAlpha: boolean }

export interface Shading {
  texture: Texels | null;
  addressU: number; addressV: number; borderColor: number;
  linear: boolean;
  perspective: boolean;
  colorOp: number; colorArg1: number; colorArg2: number;
  alphaOp: number; alphaArg1: number; alphaArg2: number;
  factor: number;
  flat: boolean;
  specular: boolean;
  fog: number | null;         // color
  cull: number;
  alphaFunc: number; alphaRef: number; // `always` when the test is off
  blend: { source: number; dest: number } | null;
  depth: { buffer: PixelBuffer; func: number; write: boolean } | null;
}

const ATTRIBUTES = ['z', 'r', 'g', 'b', 'a', 'sr', 'sg', 'sb', 'fog', 'u', 'v', 'q'] as const;
const Z = 0, R = 1, G = 2, B = 3, A = 4, SR = 5, SG = 6, SB = 7, FOG = 8, U = 9, V = 10, Q = 11, COUNT = ATTRIBUTES.length;
const MAX_DEPTH = 0xFFFF;
/** Keeps coordinates that fall between two texels from going to either by chance */
const TEXEL_BIAS = 1 / 512;

const clamp255 = (value: number): number => (value < 0 ? 0 : value > 255 ? 255 : value);

function passes(func: number, value: number, reference: number): boolean {
  switch (func) {
    case COMPARE.never: return false;
    case COMPARE.less: return value < reference;
    case COMPARE.equal: return value === reference;
    case COMPARE.lessEqual: return value <= reference;
    case COMPARE.greater: return value > reference;
    case COMPARE.notEqual: return value !== reference;
    case COMPARE.greaterEqual: return value >= reference;
    default: return true;
  }
}

function address(texel: number, size: number, mode: number): number {
  if (texel >= 0 && texel < size) return texel;
  if (mode === ADDRESS_MODE.clamp) return texel < 0 ? 0 : size - 1;
  if (mode === ADDRESS_MODE.border) return -1;
  if (mode === ADDRESS_MODE.mirror) {
    const at = ((texel % (2 * size)) + 2 * size) % (2 * size);
    return at < size ? at : 2 * size - 1 - at;
  }
  return ((texel % size) + size) % size;
}

/** How a color channel is stored in a pixel */
interface Channel { shift: number; loss: number; expand: Uint8Array }

function channel(mask: number): Channel {
  const shift = mask ? 31 - Math.clz32(mask & -mask) : 0;
  const bits = mask ? 32 - Math.clz32(mask >>> shift) : 0, max = (1 << bits) - 1;
  return { shift, loss: 8 - bits, expand: Uint8Array.from({ length: max + 1 }, (_, i) => (max ? Math.round((i * 255) / max) : 0)) };
}

type Row = Uint16Array | Uint32Array;

/** Draws triangles and lines the way Direct3D does: a pixel's center has whole coordinates, and shared edges are drawn once */
export class Rasterizer {
  private readonly red: Channel;
  private readonly green: Channel;
  private readonly blue: Channel;
  private readonly fixedBits: number;
  private readonly value = new Float64Array(COUNT);
  private readonly step = new Float64Array(COUNT);
  // The texture color and the color so far of the pixel in work
  private tr = 0; private tg = 0; private tb = 0; private ta = 0;
  private cr = 0; private cg = 0; private cb = 0; private ca = 0;

  constructor(private readonly memory: Emulator['memory'], private readonly target: PixelBuffer, private readonly clip: Rect, private readonly shading: Shading) {
    const { format }: { format: PixelFormat } = target;
    [this.red, this.green, this.blue] = [format.r, format.g, format.b].map(channel);
    this.fixedBits = format.a;
  }

  triangle(a: Vertex, b: Vertex, c: Vertex): void {
    const { cull } = this.shading;
    const area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    if (!area || !Number.isFinite(area)) return;
    if ((cull === CULL.clockwise && area > 0) || (cull === CULL.counterclockwise && area < 0)) return;

    const [va, vb, vc] = [a, b, c].map(vertex => this.attributes(vertex));
    const dx = new Float64Array(COUNT), dy = new Float64Array(COUNT);
    for (let i = 0; i < COUNT; i++) {
      const ab = vb[i] - va[i], ac = vc[i] - va[i];
      dx[i] = (ab * (c.y - a.y) - ac * (b.y - a.y)) / area;
      dy[i] = (ac * (b.x - a.x) - ab * (c.x - a.x)) / area;
    }
    if (this.shading.flat) for (const i of [R, G, B, A, SR, SG, SB]) dx[i] = dy[i] = 0;

    const [top, middle, bottom] = [a, b, c].sort((p, q) => p.y - q.y);
    const edge = (p: Vertex, q: Vertex, y: number): number => p.x + ((y - p.y) * (q.x - p.x)) / (q.y - p.y);
    const first = Math.max(Math.ceil(top.y), this.clip.top), last = Math.min(Math.ceil(bottom.y), this.clip.bottom);
    for (let y = first; y < last; y++) {
      const long = edge(top, bottom, y);
      const short = y < middle.y ? edge(top, middle, y) : edge(middle, bottom, y);
      const left = Math.max(Math.ceil(Math.min(long, short)), this.clip.left);
      const right = Math.min(Math.ceil(Math.max(long, short)), this.clip.right);
      if (left >= right) continue;
      for (let i = 0; i < COUNT; i++) this.value[i] = va[i] + (left - a.x) * dx[i] + (y - a.y) * dy[i];
      this.step.set(dx);
      this.span(y, left, right);
    }
  }

  line(a: Vertex, b: Vertex): void {
    const length = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    if (!Number.isFinite(length)) return;
    const from = this.attributes(a), to = this.attributes(b);
    this.step.fill(0);
    for (let i = 0; i < Math.max(1, Math.ceil(length)); i++) {
      const t = length ? i / length : 0;
      const x = Math.round(a.x + (b.x - a.x) * t), y = Math.round(a.y + (b.y - a.y) * t);
      if (x < this.clip.left || x >= this.clip.right || y < this.clip.top || y >= this.clip.bottom) continue;
      for (let j = 0; j < COUNT; j++) this.value[j] = from[j] + (this.shading.flat && j >= R && j <= SB ? 0 : (to[j] - from[j]) * t);
      this.span(y, x, x + 1);
    }
  }

  private attributes(vertex: Vertex): number[] {
    const q = this.shading.perspective ? vertex.rhw : 1;
    return [vertex.z, vertex.r, vertex.g, vertex.b, vertex.a, vertex.sr, vertex.sg, vertex.sb, vertex.fog, vertex.u * q, vertex.v * q, q];
  }

  private readRow(buffer: PixelBuffer, x: number, y: number, width: number): Row {
    const size = buffer.format.bpp >> 3;
    const raw = this.memory.slice(buffer.pixels + y * buffer.pitch + x * size, width * size);
    if (size === 2) return new Uint16Array(raw.buffer, raw.byteOffset, width);
    return new Uint32Array(raw.buffer, raw.byteOffset, width);
  }

  private writeRow(buffer: PixelBuffer, x: number, y: number, row: Row): void {
    this.memory.copyFrom(buffer.pixels + y * buffer.pitch + x * (buffer.format.bpp >> 3), new Uint8Array(row.buffer, row.byteOffset, row.byteLength));
  }

  private span(y: number, left: number, right: number): void {
    const { shading, value, step, red, green, blue } = this;
    const { texture, blend, depth, fog } = shading;
    const width = right - left;
    const row = this.readRow(this.target, left, y, width);
    const depths = depth ? this.readRow(depth.buffer, left, y, width) : null;
    let drawn = false;

    for (let x = 0; x < width; x++) {
      if (x) for (let i = 0; i < COUNT; i++) value[i] += step[i];
      const z = depths ? Math.round(Math.max(0, Math.min(1, value[Z])) * MAX_DEPTH) : 0;
      if (depths && !passes(depth!.func, z, depths[x])) continue;
      this.cr = clamp255(value[R]); this.cg = clamp255(value[G]); this.cb = clamp255(value[B]); this.ca = clamp255(value[A]);
      if (texture) {
        const w = 1 / value[Q];
        if (!this.sample(texture, value[U] * w * texture.width, value[V] * w * texture.height)) continue;
        this.combine();
      }
      if (shading.alphaFunc !== COMPARE.always && !passes(shading.alphaFunc, Math.round(this.ca), shading.alphaRef)) continue;
      let r = this.cr, g = this.cg, b = this.cb;
      if (shading.specular) { r += clamp255(value[SR]); g += clamp255(value[SG]); b += clamp255(value[SB]); }
      if (fog !== null) {
        const clear = clamp255(value[FOG]) / 255;
        r = ((fog >> 16) & 0xFF) * (1 - clear) + clamp255(r) * clear;
        g = ((fog >> 8) & 0xFF) * (1 - clear) + clamp255(g) * clear;
        b = (fog & 0xFF) * (1 - clear) + clamp255(b) * clear;
      }
      r = clamp255(r); g = clamp255(g); b = clamp255(b);
      if (blend) {
        const old = row[x];
        const dr = red.expand[(old >>> red.shift) & (red.expand.length - 1)];
        const dg = green.expand[(old >>> green.shift) & (green.expand.length - 1)];
        const db = blue.expand[(old >>> blue.shift) & (blue.expand.length - 1)];
        const alpha = this.ca / 255, { source, dest } = blend;
        const nr = r * factor(source, alpha, r, dr) + dr * factor(dest, alpha, r, dr);
        const ng = g * factor(source, alpha, g, dg) + dg * factor(dest, alpha, g, dg);
        const nb = b * factor(source, alpha, b, db) + db * factor(dest, alpha, b, db);
        r = clamp255(nr); g = clamp255(ng); b = clamp255(nb);
      }
      // Rounded to 8 bits first, so that a color that only passes through keeps its value
      row[x] = ((Math.round(r) >> red.loss) << red.shift) | ((Math.round(g) >> green.loss) << green.shift)
        | ((Math.round(b) >> blue.loss) << blue.shift) | this.fixedBits;
      if (depths && depth!.write) depths[x] = z;
      drawn = true;
    }
    if (!drawn) return;
    this.writeRow(this.target, left, y, row);
    if (depths && depth!.write) this.writeRow(depth!.buffer, left, y, depths);
  }

  /** Get the texture color at a place; false when it is the color key */
  private sample(texture: Texels, u: number, v: number): boolean {
    const { shading } = this, { width, height, colors, keyed } = texture;
    const at = (tu: number, tv: number): number => {
      const x = address(tu, width, shading.addressU), y = address(tv, height, shading.addressV);
      return x < 0 || y < 0 ? -1 : y * width + x;
    };
    const colorAt = (index: number): number => (index < 0 ? shading.borderColor : colors[index]);
    const nearest = at(Math.floor(u + TEXEL_BIAS), Math.floor(v + TEXEL_BIAS));
    if (keyed && nearest >= 0 && keyed[nearest]) return false;
    if (!shading.linear) {
      const color = colorAt(nearest);
      this.tr = color & 0xFF; this.tg = (color >> 8) & 0xFF; this.tb = (color >> 16) & 0xFF; this.ta = color >>> 24;
      return true;
    }
    const left = Math.floor(u - 0.5), top = Math.floor(v - 0.5), fu = u - 0.5 - left, fv = v - 0.5 - top;
    this.tr = this.tg = this.tb = this.ta = 0;
    for (let i = 0; i < 4; i++) {
      const weight = (i & 1 ? fu : 1 - fu) * (i & 2 ? fv : 1 - fv);
      if (!weight) continue;
      let index = at(left + (i & 1), top + (i >> 1));
      if (keyed && index >= 0 && keyed[index]) index = nearest;
      const color = colorAt(index);
      this.tr += (color & 0xFF) * weight; this.tg += ((color >> 8) & 0xFF) * weight;
      this.tb += ((color >> 16) & 0xFF) * weight; this.ta += (color >>> 24) * weight;
    }
    return true;
  }

  /** Put the texture and the vertex color together */
  private combine(): void {
    const { shading } = this;
    const { cr, cg, cb, ca, tr, tg, tb, ta } = this;
    if (shading.colorOp === TEXTURE_OP.disable) return;
    const argument = (which: number, current: number, texel: number, shift: number): number => {
      const kind = which & TEXTURE_ARG.mask, replicate = which & TEXTURE_ARG.alphaReplicate;
      const result = kind === TEXTURE_ARG.texture ? (replicate ? ta : texel)
        : kind === TEXTURE_ARG.factor ? (shading.factor >>> (replicate ? 24 : shift)) & 0xFF : replicate ? ca : current;
      return which & TEXTURE_ARG.complement ? 255 - result : result;
    };
    const mix = (op: number, one: number, two: number): number => {
      switch (op) {
        case TEXTURE_OP.selectArg1: return one;
        case TEXTURE_OP.selectArg2: return two;
        case TEXTURE_OP.modulate: return (one * two) / 255;
        case TEXTURE_OP.modulate2x: return clamp255((one * two * 2) / 255);
        case TEXTURE_OP.modulate4x: return clamp255((one * two * 4) / 255);
        case TEXTURE_OP.add: return clamp255(one + two);
        case TEXTURE_OP.addSigned: return clamp255(one + two - 128);
        case TEXTURE_OP.addSigned2x: return clamp255((one + two - 128) * 2);
        case TEXTURE_OP.subtract: return clamp255(one - two);
        case TEXTURE_OP.addSmooth: return clamp255(one + two - (one * two) / 255);
        case TEXTURE_OP.blendDiffuseAlpha: return (one * ca + two * (255 - ca)) / 255;
        case TEXTURE_OP.blendTextureAlpha: return (one * ta + two * (255 - ta)) / 255;
        case TEXTURE_OP.blendFactorAlpha: { const f = shading.factor >>> 24; return (one * f + two * (255 - f)) / 255; }
        default: return one;
      }
    };
    const { colorOp, colorArg1, colorArg2, alphaOp, alphaArg1, alphaArg2 } = shading;
    this.cr = mix(colorOp, argument(colorArg1, cr, tr, 16), argument(colorArg2, cr, tr, 16));
    this.cg = mix(colorOp, argument(colorArg1, cg, tg, 8), argument(colorArg2, cg, tg, 8));
    this.cb = mix(colorOp, argument(colorArg1, cb, tb, 0), argument(colorArg2, cb, tb, 0));
    if (alphaOp !== TEXTURE_OP.disable) this.ca = mix(alphaOp, argument(alphaArg1, ca, ta, 24), argument(alphaArg2, ca, ta, 24));
  }
}

/** Blend factor of one channel; targets have no alpha of their own */
function factor(kind: number, alpha: number, source: number, dest: number): number {
  switch (kind) {
    case BLEND.zero: case BLEND.invDestAlpha: case BLEND.srcAlphaSat: return 0;
    case BLEND.srcColor: return source / 255;
    case BLEND.invSrcColor: return 1 - source / 255;
    case BLEND.srcAlpha: return alpha;
    case BLEND.invSrcAlpha: return 1 - alpha;
    case BLEND.destColor: return dest / 255;
    case BLEND.invDestColor: return 1 - dest / 255;
    default: return 1;
  }
}
