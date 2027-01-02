/** Functions of OPENGL32.DLL that hand over vertices: one by one, from arrays and from evaluators */
import * as GL from './constants';
import type { GLContext } from './context';
import { mapSize } from './evaluators';
import { normalized, TYPE_BYTES, TYPE_OF, type Registrar, type ValueType } from './registrar';
import type { ClientArray } from './state';

type Take = (c: GLContext, v: number[]) => void;
const SIGNED: ValueType[] = ['d', 'f', 'i', 's'], ALL: ValueType[] = ['b', 'd', 'f', 'i', 's', 'ub', 'ui', 'us'];
const inside = { inside: true };
const letter = (type: ValueType): string => (type === 'ui' ? 'u' : type);

/** A function for each type and number of values, with the values as arguments or, with a v at the end, in memory */
function family(gl: Registrar, prefix: string, sizes: number[], types: ValueType[], take: Take, { norm = false, withSize = true, suffix = '', extension = false } = {}): void {
  for (const size of sizes) {
    for (const type of types) {
      const name = `${prefix}${withSize ? size : ''}${type}`, convert = norm && type !== 'f' && type !== 'd';
      const values = (v: number[]): number[] => (convert ? v.map(value => normalized(type, value)) : v);
      // Types with two letters cannot be given in a signature: they are widened by the caller and narrowed here
      const wide = type === 'ub' || type === 'us' ? 'u' : letter(type), mask = type === 'ub' ? 0xFF : type === 'us' ? 0xFFFF : 0;
      gl.command(name + suffix, wide.repeat(size), (c: GLContext, ...v: number[]) => take(c, v), { inside: true, extension, prepare: (_, v) => values(mask ? v.map(value => value & mask) : v) });
      gl.command(`${name}v${suffix}`, 'u', (c: GLContext, ...v: number[]) => take(c, v), { inside: true, extension, prepare: (_, [at]) => values(gl.readAll(at, type, size)) });
    }
  }
}

const vertex: Take = (c, [x, y, z = 0, w = 1]) => c.assembler.vertex(x, y, z, w);
const color: Take = ({ state: { attributes: { current } } }, [r, g, b, a = 1]) => { current.color = [r, g, b, a]; };
const normal: Take = ({ state: { attributes: { current } } }, v) => { current.normal = v; };
const textureCoordinate = (c: GLContext, unit: number, [s, t = 0, r = 0, q = 1]: number[]): void => {
  const { current } = c.state.attributes;
  if (!(unit in current.texCoord)) { c.fail(GL.INVALID_ENUM); return; }
  current.texCoord = current.texCoord.map((old, i) => (i === unit ? [s, t, r, q] : old));
};

function registerSingle(gl: Registrar): void {
  gl.command('glBegin', 'u', (c: GLContext, mode: number) => { if (mode > GL.POLYGON) c.fail(GL.INVALID_ENUM); else c.assembler.begin(mode); });
  gl.command('glEnd', '', (c: GLContext) => { if (c.assembler.mode < 0) c.fail(GL.INVALID_OPERATION); else c.assembler.end(); }, inside);
  family(gl, 'glVertex', [2, 3, 4], SIGNED, vertex);
  family(gl, 'glColor', [3, 4], ALL, color, { norm: true });
  family(gl, 'glNormal', [3], ['b', 'd', 'f', 'i', 's'], normal, { norm: true });
  family(gl, 'glTexCoord', [1, 2, 3, 4], SIGNED, (c, v) => textureCoordinate(c, 0, v));
  family(gl, 'glIndex', [1], [...SIGNED, 'ub'], (c, [index]) => { c.state.attributes.current.index = index; }, { withSize: false });
  family(gl, 'glRasterPos', [2, 3, 4], SIGNED, (c, [x, y, z = 0, w = 1]) => c.raster.position(x, y, z, w));
  for (const suffix of ['', 'ARB']) family(gl, 'glWindowPos', [2, 3], SIGNED, (c, [x, y, z = 0]) => c.raster.windowPosition(x, y, z), { suffix, extension: true });
  // Coordinates for a unit of its own, as two extensions have them
  for (const [prefix, suffix, first] of [['glMultiTexCoord', 'ARB', GL.TEXTURE0], ['glMTexCoord', 'SGIS', GL.TEXTURE0_SGIS]] as const) {
    for (const size of [1, 2, 3, 4]) {
      for (const type of SIGNED) {
        gl.command(`${prefix}${size}${type}${suffix}`, `u${type.repeat(size)}`, (c: GLContext, target: number, ...v: number[]) => textureCoordinate(c, target - first, v), { inside: true, extension: true });
        gl.command(`${prefix}${size}${type}v${suffix}`, 'uu', (c: GLContext, target: number, ...v: number[]) => textureCoordinate(c, target - first, v),
          { inside: true, extension: true, prepare: (_, [target, at]) => [target, ...gl.readAll(at, type, size)] });
      }
    }
  }
  const edge = (c: GLContext, flag: number): void => { c.state.attributes.current.edgeFlag = (flag & 0xFF) !== 0; };
  gl.command('glEdgeFlag', 'u', edge, inside);
  gl.command('glEdgeFlagv', 'u', edge, { inside: true, prepare: (_, [at]) => [gl.read(at, 'ub')] });
  const rectangle = (c: GLContext, x1: number, y1: number, x2: number, y2: number): void => {
    c.assembler.begin(GL.POLYGON);
    for (const [x, y] of [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]) c.assembler.vertex(x, y, 0, 1);
    c.assembler.end();
  };
  for (const type of SIGNED) {
    gl.command(`glRect${type}`, type.repeat(4), rectangle);
    gl.command(`glRect${type}v`, 'uu', rectangle, { prepare: (_, [from, to]) => [...gl.readAll(from, type, 2), ...gl.readAll(to, type, 2)] });
  }
}

/** The values of some vertices from one array, as they go into the current state */
interface Fetched { size: number; values: Float64Array }

function registerArrays(gl: Registrar): void {
  const fetch = ({ enabled, size, type, stride, pointer }: ClientArray, first: number, count: number, norm: boolean): Fetched | null => {
    const kind = TYPE_OF[type];
    if (!enabled || !pointer || !kind) return null;
    const bytes = TYPE_BYTES[kind], step = stride || bytes * size, values = new Float64Array(size * count);
    const raw = gl.emu.memory.slice(pointer + first * step, count ? (count - 1) * step + bytes * size : 0), view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const read = kind === 'f' ? (at: number) => view.getFloat32(at, true) : kind === 'd' ? (at: number) => view.getFloat64(at, true) : kind === 'ub' ? (at: number) => view.getUint8(at)
      : kind === 'b' ? (at: number) => view.getInt8(at) : kind === 's' ? (at: number) => view.getInt16(at, true) : kind === 'us' ? (at: number) => view.getUint16(at, true)
        : kind === 'i' ? (at: number) => view.getInt32(at, true) : (at: number) => view.getUint32(at, true);
    for (let i = 0, to = 0; i < count; i++) {
      for (let c = 0; c < size; c++, to++) { const value = read(i * step + c * bytes); values[to] = norm ? normalized(kind, value) : value; }
    }
    return { size, values };
  };
  type Arrays = { vertex: Fetched | null; normal: Fetched | null; color: Fetched | null; index: Fetched | null; edgeFlag: Fetched | null; texCoord: (Fetched | null)[] };
  const fetchAll = ({ state: { arrays } }: GLContext, first: number, count: number): Arrays => ({
    vertex: fetch(arrays.vertex, first, count, false), normal: fetch(arrays.normal, first, count, true), color: fetch(arrays.color, first, count, true),
    index: fetch(arrays.index, first, count, false), edgeFlag: fetch(arrays.edgeFlag, first, count, false), texCoord: arrays.texCoord.map(array => fetch(array, first, count, false)),
  });
  const at = (fetched: Fetched, i: number): number[] => {
    const { size, values } = fetched, from = i * size, out = new Array<number>(size);
    for (let c = 0; c < size; c++) out[c] = values[from + c];
    return out;
  };
  const element = (c: GLContext, arrays: Arrays, i: number): void => {
    const { current } = c.state.attributes;
    if (arrays.normal) current.normal = at(arrays.normal, i);
    if (arrays.color) color(c, at(arrays.color, i));
    if (arrays.index) [current.index] = at(arrays.index, i);
    if (arrays.edgeFlag) current.edgeFlag = arrays.edgeFlag.values[i] !== 0;
    for (let unit = 0; unit < arrays.texCoord.length; unit++) { const coordinates = arrays.texCoord[unit]; if (coordinates) textureCoordinate(c, unit, at(coordinates, i)); }
    if (arrays.vertex) vertex(c, at(arrays.vertex, i));
  };
  /** Draw vertices by their places in `arrays`; what was the current colour and so on stays */
  const draw = (c: GLContext, mode: number, arrays: Arrays, places: ArrayLike<number>): void => {
    if (!arrays.vertex) return;
    const { current } = c.state.attributes, { color: oldColor, normal: oldNormal, texCoord, index, edgeFlag } = current;
    c.assembler.begin(mode);
    for (let i = 0; i < places.length; i++) element(c, arrays, places[i]);
    c.assembler.end();
    Object.assign(current, { color: oldColor, normal: oldNormal, texCoord, index, edgeFlag });
  };
  gl.command('glArrayElement', 'i', (c: GLContext, arrays: Arrays) => element(c, arrays, 0), { inside: true, prepare: (c, [i]) => [fetchAll(c, i, 1)] });
  const valid = (c: GLContext, mode: number, count: number): boolean => {
    if (mode > GL.POLYGON) c.fail(GL.INVALID_ENUM); else if (count < 0) c.fail(GL.INVALID_VALUE); else return true;
    return false;
  };
  const nothing: Arrays = { vertex: null, normal: null, color: null, index: null, edgeFlag: null, texCoord: [] };
  gl.command('glDrawArrays', 'uii', draw, {
    prepare: (c, [mode, first, count]) => (valid(c, mode, count) ? [mode, fetchAll(c, first, count), Uint32Array.from({ length: count }, (_, i) => i)] : [mode, nothing, []]),
  });
  const indexed = (c: GLContext, mode: number, count: number, type: number, address: number): unknown[] => {
    const kind = TYPE_OF[type];
    if (!valid(c, mode, count)) return [mode, nothing, []];
    if (kind !== 'ub' && kind !== 'us' && kind !== 'ui') { c.fail(GL.INVALID_ENUM); return [mode, nothing, []]; }
    const places = Uint32Array.from(gl.readAll(address, kind, count));
    let first = Infinity, last = -1;
    for (const place of places) { first = Math.min(first, place); last = Math.max(last, place); }
    return last < 0 ? [mode, nothing, []] : [mode, fetchAll(c, first, last - first + 1), places.map(place => place - first)];
  };
  gl.command('glDrawElements', 'uiuu', draw, { prepare: (c, [mode, count, type, address]) => indexed(c, mode, count, type, address) });
  gl.command('glDrawRangeElementsEXT', 'uuuiuu', draw, { extension: true, prepare: (c, [mode, , , count, type, address]) => indexed(c, mode, count, type, address) });
  gl.command('glDrawRangeElements', 'uuuiuu', draw, { extension: true, prepare: (c, [mode, , , count, type, address]) => indexed(c, mode, count, type, address) });

  // Where the arrays are. None of this goes into display lists
  const set = (array: ClientArray, size: number, type: number, stride: number, pointer: number): void => { Object.assign(array, { size, type, stride, pointer }); };
  type Name = 'vertex' | 'normal' | 'color' | 'index' | 'edgeFlag' | 'texCoord';
  const pick = ({ state: { arrays, clientUnit } }: GLContext, name: Name): ClientArray => (name === 'texCoord' ? arrays.texCoord[clientUnit] : arrays[name]);
  for (const [fn, name] of [['glVertexPointer', 'vertex'], ['glColorPointer', 'color'], ['glTexCoordPointer', 'texCoord']] as const) {
    gl.direct(fn, 'iuiu', (c, size, type, stride, pointer) => { if (stride < 0) c.fail(GL.INVALID_VALUE); else set(pick(c, name), size, type, stride, pointer); });
    gl.direct(`${fn}EXT`, 'iuiiu', (c, size, type, stride, _count, pointer) => set(pick(c, name), size, type, stride, pointer), { extension: true });
  }
  for (const [fn, name, size] of [['glNormalPointer', 'normal', 3], ['glIndexPointer', 'index', 1]] as const) {
    gl.direct(fn, 'uiu', (c, type, stride, pointer) => { if (stride < 0) c.fail(GL.INVALID_VALUE); else set(pick(c, name), size, type, stride, pointer); });
    gl.direct(`${fn}EXT`, 'uiiu', (c, type, stride, _count, pointer) => set(pick(c, name), size, type, stride, pointer), { extension: true });
  }
  gl.direct('glEdgeFlagPointer', 'iu', (c, stride, pointer) => set(pick(c, 'edgeFlag'), 1, GL.UNSIGNED_BYTE, stride, pointer));
  gl.direct('glEdgeFlagPointerEXT', 'iiu', (c, stride, _count, pointer) => set(pick(c, 'edgeFlag'), 1, GL.UNSIGNED_BYTE, stride, pointer), { extension: true });
  gl.alias('glArrayElementEXT', 'glArrayElement');
  gl.alias('glDrawArraysEXT', 'glDrawArrays');
  // The arrays are read anew for every drawing: locking them changes nothing
  gl.direct('glLockArraysEXT', 'ii', () => undefined, { extension: true });
  gl.direct('glUnlockArraysEXT', '', () => undefined, { extension: true });

  const names: Record<number, Name> = {
    [GL.VERTEX_ARRAY]: 'vertex', [GL.NORMAL_ARRAY]: 'normal', [GL.COLOR_ARRAY]: 'color', [GL.INDEX_ARRAY]: 'index', [GL.TEXTURE_COORD_ARRAY]: 'texCoord', [GL.EDGE_FLAG_ARRAY]: 'edgeFlag',
  };
  for (const [fn, enabled] of [['glEnableClientState', true], ['glDisableClientState', false]] as const) {
    gl.direct(fn, 'u', (c, array) => { if (names[array]) pick(c, names[array]).enabled = enabled; else c.fail(GL.INVALID_ENUM); });
  }
  gl.direct('glInterleavedArrays', 'uiu', (c, format, stride, pointer) => {
    const layout = INTERLEAVED[format - FIRST_INTERLEAVED];
    if (!layout) { c.fail(GL.INVALID_ENUM); return; }
    const [texCoord, colorSize, colorType, hasNormal, size] = layout;
    let offset = 0;
    const part = (name: Name, count: number, type: number): (() => void) => {
      const array = pick(c, name), start = offset;
      array.enabled = count > 0;
      if (count) offset += type === GL.UNSIGNED_BYTE ? 4 : count * 4;
      return () => { if (count) set(array, count, type, stride || offset, pointer + start); };
    };
    const parts = [part('texCoord', texCoord, GL.FLOAT), part('color', colorSize, colorType), part('normal', hasNormal ? 3 : 0, GL.FLOAT), part('vertex', size, GL.FLOAT)];
    for (const apply of parts) apply();
    c.state.arrays.edgeFlag.enabled = c.state.arrays.index.enabled = false;
  });
  const pointers: Record<number, (c: GLContext) => number> = {
    [GL.FEEDBACK_BUFFER_POINTER]: c => c.hits.feedback.address, [GL.SELECTION_BUFFER_POINTER]: c => c.hits.selection.address,
  };
  (['vertex', 'normal', 'color', 'index', 'texCoord', 'edgeFlag'] as const).forEach((name, i) => { pointers[GL.VERTEX_ARRAY_POINTER + i] = c => pick(c, name).pointer; });
  gl.direct('glGetPointerv', 'uu', (c, name, address) => { if (pointers[name]) gl.write(address, 'ui', [pointers[name](c)]); else c.fail(GL.INVALID_ENUM); });
  gl.alias('glGetPointervEXT', 'glGetPointerv');
  for (const [suffix, first] of [['glClientActiveTextureARB', GL.TEXTURE0], ['glSelectTextureCoordSetSGIS', GL.TEXTURE0_SGIS]] as const) {
    gl.direct(suffix, 'u', (c, unit) => { if (unit - first in c.state.arrays.texCoord) c.state.clientUnit = unit - first; else c.fail(GL.INVALID_ENUM); }, { extension: true });
  }
}
/** What the formats of glInterleavedArrays hold: sizes of texture coordinates and colours, type of the colours, normals, size of the vertices */
const FIRST_INTERLEAVED = 0x2A20;
const INTERLEAVED: [texCoord: number, color: number, colorType: number, normal: boolean, vertex: number][] = [
  [0, 0, GL.FLOAT, false, 2], [0, 0, GL.FLOAT, false, 3], [0, 4, GL.UNSIGNED_BYTE, false, 2], [0, 4, GL.UNSIGNED_BYTE, false, 3], [0, 3, GL.FLOAT, false, 3],
  [0, 0, GL.FLOAT, true, 3], [0, 4, GL.FLOAT, true, 3], [2, 0, GL.FLOAT, false, 3], [4, 0, GL.FLOAT, false, 4], [2, 4, GL.UNSIGNED_BYTE, false, 3],
  [2, 3, GL.FLOAT, false, 3], [2, 0, GL.FLOAT, true, 3], [2, 4, GL.FLOAT, true, 3], [4, 4, GL.FLOAT, true, 4],
];

function registerEvaluators(gl: Registrar): void {
  const define = (c: GLContext, target: number, order: [number, number], domain: [number, number, number, number], points: Float64Array): void => {
    if (points.length) c.evaluators.maps.set(target, { size: mapSize(target)!, order, domain, points });
  };
  /** Control points without the gaps between them; empty after an error */
  const readPoints = (c: GLContext, type: 'f' | 'd', target: number, [uStride, uOrder]: number[], [vStride, vOrder]: number[], address: number): Float64Array => {
    const size = mapSize(target);
    if (!size) { c.fail(GL.INVALID_ENUM); return new Float64Array(); }
    if (uStride < size || vStride < size || uOrder < 1 || vOrder < 1) { c.fail(GL.INVALID_VALUE); return new Float64Array(); }
    const out = new Float64Array(uOrder * vOrder * size);
    for (let i = 0; i < uOrder; i++) for (let j = 0; j < vOrder; j++) out.set(gl.readAll(address + (i * uStride + j * vStride) * TYPE_BYTES[type], type, size), (i * vOrder + j) * size);
    return out;
  };
  for (const type of ['f', 'd'] as const) {
    gl.command(`glMap1${type}`, `u${type}${type}iiu`, define, {
      prepare: (c, [target, u1, u2, stride, order, address]) => [target, [order, 1], [u1, u2, 0, 1], readPoints(c, type, target, [stride, order], [Infinity, 1], address)],
    });
    gl.command(`glMap2${type}`, `u${type}${type}ii${type}${type}iiu`, define, {
      prepare: (c, [target, u1, u2, uStride, uOrder, v1, v2, vStride, vOrder, address]) => [target, [uOrder, vOrder], [u1, u2, v1, v2], readPoints(c, type, target, [uStride, uOrder], [vStride, vOrder], address)],
    });
    gl.command(`glMapGrid1${type}`, `i${type}${type}`, (c: GLContext, ...grid: number[]) => { c.state.attributes.grid.one = grid; });
    gl.command(`glMapGrid2${type}`, `i${type}${type}i${type}${type}`, (c: GLContext, ...grid: number[]) => { c.state.attributes.grid.two = grid; });
    gl.command(`glEvalCoord1${type}`, type, (c: GLContext, u: number) => c.evaluators.coordinate(u), inside);
    gl.command(`glEvalCoord2${type}`, type + type, (c: GLContext, u: number, v: number) => c.evaluators.coordinate(u, v), inside);
    gl.command(`glEvalCoord1${type}v`, 'u', (c: GLContext, u: number) => c.evaluators.coordinate(u), { inside: true, prepare: (_, [at]) => gl.readAll(at, type, 1) });
    gl.command(`glEvalCoord2${type}v`, 'u', (c: GLContext, u: number, v: number) => c.evaluators.coordinate(u, v), { inside: true, prepare: (_, [at]) => gl.readAll(at, type, 2) });
  }
  gl.command('glEvalPoint1', 'i', (c: GLContext, i: number) => c.evaluators.point(i), inside);
  gl.command('glEvalPoint2', 'ii', (c: GLContext, i: number, j: number) => c.evaluators.point(i, j), inside);
  gl.command('glEvalMesh1', 'uii', (c: GLContext, mode: number, from: number, to: number) => c.evaluators.mesh1(mode, from, to));
  gl.command('glEvalMesh2', 'uiiii', (c: GLContext, mode: number, i1: number, i2: number, j1: number, j2: number) => c.evaluators.mesh2(mode, i1, i2, j1, j2));
  for (const type of ['d', 'f', 'i'] as const) {
    gl.direct(`glGetMap${type}v`, 'uuu', (c, target, what, address) => {
      if (!mapSize(target)) { c.fail(GL.INVALID_ENUM); return; }
      const { order, domain, points } = c.evaluators.get(target), count = target >= GL.MAP2_COLOR_4 ? 2 : 1;
      const values = what === GL.COEFF ? [...points] : what === GL.ORDER ? order.slice(0, count) : what === GL.DOMAIN ? domain.slice(0, count * 2) : null;
      if (values) gl.write(address, type, type === 'i' ? values.map(Math.round) : values); else c.fail(GL.INVALID_ENUM);
    });
  }
}

export function registerVertexFunctions(gl: Registrar): void {
  registerSingle(gl);
  registerArrays(gl);
  registerEvaluators(gl);
}
