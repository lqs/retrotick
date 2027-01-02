/** wglUseFontBitmaps and wglUseFontOutlines: display lists that draw the characters of a font */
import { applyFont, getTextMetrics } from '../../../gdi';
import { getDCFont } from '../gdi32/_helpers';
import { trace, type Point } from '../gdi32/path-shape';
import * as GL from './constants';
import type { GLContext } from './context';
import type { Registrar } from './registrar';
import { packedStore } from './textures';

const GGO_BITMAP = 1, GDI_ERROR = 0xFFFFFFFF, SIZEOF_GLYPHMETRICS = 20, GLYPHMETRICSFLOAT_FLOATS = 6;
const WGL_FONT_LINES = 0;
/** Pixels of the em square from which outlines are taken */
const EM = 192, MARGIN = 64, HALF_COVERED = 128;
/** Edges that meet in a smaller angle are parts of a curve: cosine */
const SMOOTH = 0.8;

function useFontBitmaps(gl: Registrar, c: GLContext, suffix: string, [hdc, first, count, base]: number[]): number {
  const { emu } = gl, { memory } = emu, metrics = emu.allocHeap(SIZEOF_GLYPHMETRICS + 16);
  // The identity matrix
  gl.write(metrics + SIZEOF_GLYPHMETRICS, 'ui', [0x10000, 0, 0, 0x10000]);
  const outline = (code: number, size: number, buffer: number): number =>
    emu.callApi(`GDI32.DLL:GetGlyphOutline${suffix}`, hdc, code, GGO_BITMAP, metrics, size, buffer, metrics + SIZEOF_GLYPHMETRICS);
  for (let i = 0; i < count; i++) {
    const size = outline(first + i, 0, 0);
    if (size === GDI_ERROR) return 0;
    const buffer = size ? emu.allocHeap(size) : 0;
    if (size) outline(first + i, size, buffer);
    const [width, height, left, top] = gl.readAll(metrics, 'i', 4), advance = gl.read(metrics + 16, 's'), pitch = size / height;
    // The lowest line comes first
    const data = size ? new Uint8Array(size) : null;
    if (data) for (let y = 0; y < height; y++) data.set(memory.slice(buffer + y * pitch, pitch), (height - 1 - y) * pitch);
    c.state.objects.lists.set(base + i, [() => c.raster.bitmap(data ? width : 0, data ? height : 0, -left, height - top, advance, 0, data, { ...packedStore, alignment: 4 })]);
  }
  return 1;
}

interface Glyph { outlines: Point[][]; box: number[]; advance: number }

/** The outlines of a character, with an em square of 1 and y growing upwards */
function outlineOf(gl: Registrar, hdc: number, text: string): Glyph {
  const ctx = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!, font = { ...getDCFont(gl.emu, hdc), height: -EM, width: 0 };
  applyFont(ctx, font);
  const advance = ctx.measureText(text).width, width = Math.ceil(advance) + 2 * MARGIN, { ascent, height: lineHeight } = getTextMetrics(ctx, font), height = lineHeight + 2 * MARGIN;
  ctx.canvas.width = width;
  ctx.canvas.height = height;
  applyFont(ctx, font);
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(text, MARGIN, MARGIN + ascent);
  const { data } = ctx.getImageData(0, 0, width, height);
  const outlines = trace((x, y) => data[(y * width + x) * 4 + 3] >= HALF_COVERED, width, height, 1)
    .map(({ points }) => points.map(({ x, y }) => ({ x: (x - MARGIN) / EM, y: (MARGIN + ascent - y) / EM })));
  const all = outlines.flat(), xs = all.map(point => point.x), ys = all.map(point => point.y);
  const [left, right, bottom, top] = all.length ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] : [0, 0, 0, 0];
  return { outlines, box: [right - left, top - bottom, left, top], advance: advance / EM };
}

/** The inside of outlines, where those within others are holes, cut into pieces between two heights */
function slices(outlines: Point[][]): [Point, Point, Point, Point][] {
  const edges = outlines.flatMap(points => points.map((from, i) => { const to = points[(i + 1) % points.length]; return from.y < to.y ? [from, to] : [to, from]; })).filter(([low, high]) => low.y < high.y);
  const heights = [...new Set(outlines.flat().map(({ y }) => y))].sort((a, b) => a - b), out: [Point, Point, Point, Point][] = [];
  const at = ([low, high]: Point[], y: number): number => low.x + (high.x - low.x) * (y - low.y) / (high.y - low.y);
  for (let i = 0; i + 1 < heights.length; i++) {
    const bottom = heights[i], top = heights[i + 1], middle = (bottom + top) / 2;
    const crossed = edges.filter(([low, high]) => low.y < middle && high.y > middle).sort((a, b) => at(a, middle) - at(b, middle));
    for (let e = 0; e + 1 < crossed.length; e += 2) {
      const [left, right] = [crossed[e], crossed[e + 1]];
      out.push([{ x: at(left, bottom), y: bottom }, { x: at(right, bottom), y: bottom }, { x: at(right, top), y: top }, { x: at(left, top), y: top }]);
    }
  }
  return out;
}

/** Normals at both ends of each side of an outline; curves are smooth */
function sideNormals(points: Point[]): [Point, Point][] {
  const normals = points.map((from, i) => {
    const to = points[(i + 1) % points.length], length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    return { x: -(to.y - from.y) / length, y: (to.x - from.x) / length };
  });
  const meet = (own: Point, other: Point): Point => {
    if (own.x * other.x + own.y * other.y < SMOOTH) return own;
    const x = own.x + other.x, y = own.y + other.y, length = Math.hypot(x, y);
    return { x: x / length, y: y / length };
  };
  return normals.map((normal, i) => [meet(normal, normals[(i + normals.length - 1) % normals.length]), meet(normal, normals[(i + 1) % normals.length])]);
}

function drawOutline(c: GLContext, glyph: Glyph, pieces: ReturnType<typeof slices>, extrusion: number, lines: boolean): void {
  const { assembler, state: { attributes: { current } } } = c, normal = current.normal, depths = extrusion ? [0, -extrusion] : [0];
  const shape = (mode: number, points: [Point, number][]): void => {
    assembler.begin(mode);
    for (const [{ x, y }, z] of points) assembler.vertex(x, y, z, 1);
    assembler.end();
  };
  depths.forEach((z, back) => {
    current.normal = [0, 0, back ? -1 : 1];
    if (lines) for (const points of glyph.outlines) shape(GL.LINE_LOOP, points.map(point => [point, z]));
    else for (const piece of pieces) shape(GL.QUADS, (back ? [...piece].reverse() : piece).map(point => [point, z]));
  });
  if (extrusion) {
    for (const points of glyph.outlines) {
      const normals = sideNormals(points);
      points.forEach((from, i) => {
        const to = points[(i + 1) % points.length];
        if (lines) { shape(GL.LINES, [[from, 0], [from, -extrusion]]); return; }
        const [start, end] = normals[i];
        assembler.begin(GL.QUADS);
        for (const [point, n, z] of [[from, start, 0], [to, end, 0], [to, end, -extrusion], [from, start, -extrusion]] as const) {
          current.normal = [n.x, n.y, 0];
          assembler.vertex(point.x, point.y, z, 1);
        }
        assembler.end();
      });
    }
  }
  current.normal = normal;
}

export function registerFonts(gl: Registrar): void {
  for (const suffix of ['A', 'W'] as const) {
    gl.direct(`wglUseFontBitmaps${suffix}`, 'uuuu', (c, ...args) => useFontBitmaps(gl, c, suffix, args));
    // wglUseFontOutlines(hdc, first, count, base, deviation, extrusion, format, metrics)
    gl.direct(`wglUseFontOutlines${suffix}`, 'uuuuffiu', (c, hdc, first, count, base, _deviation, extrusion, format, metrics) => {
      if (!gl.emu.getDC(hdc)) return 0;
      for (let i = 0; i < count; i++) {
        const glyph = outlineOf(gl, hdc, gl.characterOf(hdc, first + i, suffix === 'W')), lines = format === WGL_FONT_LINES, pieces = lines ? [] : slices(glyph.outlines), { advance } = glyph;
        c.state.objects.lists.set(base + i, [() => {
          drawOutline(c, glyph, pieces, extrusion, lines);
          c.multiply([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, advance, 0, 0, 1]);
        }]);
        gl.write(metrics && metrics + i * GLYPHMETRICSFLOAT_FLOATS * 4, 'f', [...glyph.box, advance, 0]);
      }
      return 1;
    });
  }
}
