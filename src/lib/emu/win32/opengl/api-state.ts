/** Functions of OPENGL32.DLL that set and read the state: matrices, lights, tests, blending, display lists, selection */
import * as GL from './constants';
import type { GLContext } from './context';
import { mat4Frustum, mat4Identity, mat4Ortho, mat4Rotate, mat4Scale, mat4Translate } from './matrix';
import { layoutOf, readValues, writePixels } from './pixels';
import { GLObjects } from './objects';
import { query } from './query';
import { TYPE_OF, normalized, type Registrar } from './registrar';

const clamp = (value: number): number => Math.min(1, Math.max(0, value));
const isComparison = (func: number): boolean => func >= GL.NEVER && func <= GL.ALWAYS;
const STIPPLE_SIZE = 32, MAX_STIPPLE_FACTOR = 256, MAX_NAMES = 128, INT_MAX = 0x7FFFFFFF;

function registerMatrices(gl: Registrar): void {
  gl.command('glMatrixMode', 'u', (c: GLContext, mode: number) => {
    if (mode < GL.MODELVIEW || mode > GL.TEXTURE) c.fail(GL.INVALID_ENUM); else c.state.attributes.transform.matrixMode = mode;
  });
  gl.command('glLoadIdentity', '', (c: GLContext) => c.loadMatrix(mat4Identity()));
  gl.command('glPushMatrix', '', (c: GLContext) => c.pushMatrix());
  gl.command('glPopMatrix', '', (c: GLContext) => c.popMatrix());
  const one = mat4Identity();
  for (const type of ['f', 'd'] as const) {
    const matrix = { prepare: (_: GLContext, [at]: number[]) => [gl.readAll(at, type, 16)] };
    gl.command(`glLoadMatrix${type}`, 'u', (c: GLContext, m: number[]) => c.loadMatrix(m), matrix);
    gl.command(`glMultMatrix${type}`, 'u', (c: GLContext, m: number[]) => c.multiply(m), matrix);
    gl.command(`glTranslate${type}`, type.repeat(3), (c: GLContext, x: number, y: number, z: number) => c.multiply(mat4Translate(one, x, y, z)));
    gl.command(`glRotate${type}`, type.repeat(4), (c: GLContext, angle: number, x: number, y: number, z: number) => c.multiply(mat4Rotate(one, angle, x, y, z)));
    gl.command(`glScale${type}`, type.repeat(3), (c: GLContext, x: number, y: number, z: number) => c.multiply(mat4Scale(one, x, y, z)));
  }
  gl.command('glOrtho', 'dddddd', (c: GLContext, ...[left, right, bottom, top, near, far]: number[]) => {
    if (left === right || bottom === top || near === far) c.fail(GL.INVALID_VALUE); else c.multiply(mat4Ortho(left, right, bottom, top, near, far));
  });
  gl.command('glFrustum', 'dddddd', (c: GLContext, ...[left, right, bottom, top, near, far]: number[]) => {
    if (left === right || bottom === top || near <= 0 || far <= 0 || near === far) c.fail(GL.INVALID_VALUE); else c.multiply(mat4Frustum(left, right, bottom, top, near, far));
  });
  gl.command('glViewport', 'iiii', (c: GLContext, x: number, y: number, width: number, height: number) => {
    if (width < 0 || height < 0) c.fail(GL.INVALID_VALUE); else { c.sizeMayChange?.(); c.set('viewport', { x, y, width, height }); }
  });
  gl.command('glDepthRange', 'dd', (c: GLContext, near: number, far: number) => c.set('viewport', { near: clamp(near), far: clamp(far) }));
  gl.command('glScissor', 'iiii', (c: GLContext, x: number, y: number, width: number, height: number) => {
    if (width < 0 || height < 0) c.fail(GL.INVALID_VALUE); else c.set('scissor', { x, y, width, height });
  });
  gl.command('glClipPlane', 'uu', (c: GLContext, plane: number, equation: number[]) => c.clipPlane(plane, equation), { prepare: (_, [plane, at]) => [plane, gl.readAll(at, 'd', 4)] });
  gl.direct('glGetClipPlane', 'uu', (c, plane, address) => {
    const equation = c.state.attributes.transform.clipPlanes[plane - GL.CLIP_PLANE0];
    if (equation) gl.write(address, 'd', equation); else c.fail(GL.INVALID_ENUM);
  });
}

/** Number of values that a parameter takes */
const count = (name: number): number => ([GL.AMBIENT, GL.DIFFUSE, GL.SPECULAR, GL.POSITION, GL.EMISSION, GL.AMBIENT_AND_DIFFUSE, GL.LIGHT_MODEL_AMBIENT, GL.FOG_COLOR,
  GL.TEXTURE_ENV_COLOR, GL.OBJECT_PLANE, GL.EYE_PLANE, GL.TEXTURE_BORDER_COLOR].includes(name) ? 4 : name === GL.SPOT_DIRECTION || name === GL.COLOR_INDEXES ? 3 : 1);
const isColor = (name: number): boolean => count(name) === 4 && name !== GL.POSITION && name !== GL.OBJECT_PLANE && name !== GL.EYE_PLANE;

/** Functions that take a parameter by name: glLightf, glLighti, glLightfv and glLightiv, for one */
export function parameters(gl: Registrar, name: string, targets: number, types: ('f' | 'i' | 'd')[], run: (c: GLContext, args: number[], name: number, values: number[]) => void, inside = false): void {
  for (const type of types) {
    const signature = 'u'.repeat(targets + 1);
    const apply = (c: GLContext, args: number[], values: number[]): void => run(c, args.slice(0, targets), args[targets], values);
    gl.command(name + type, signature + type, apply, { inside, prepare: (c, args) => { if (count(args[targets]) > 1) c.fail(GL.INVALID_ENUM); return [args, [args[targets + 1]]]; } });
    gl.command(`${name}${type}v`, `${signature}u`, apply, {
      inside,
      prepare: (_, args) => {
        const values = gl.readAll(args[targets + 1], type, count(args[targets]));
        return [args, type === 'i' && isColor(args[targets]) ? values.map(value => normalized('i', value)) : values];
      },
    });
  }
}
/** The functions that read such parameters again */
export function getters(gl: Registrar, name: string, targets: number, types: ('f' | 'i' | 'd')[], find: (c: GLContext, args: number[]) => readonly number[] | null | undefined): void {
  for (const type of types) {
    gl.direct(`${name}${type}v`, 'u'.repeat(targets + 2), (c, ...args) => {
      const values = find(c, args), what = args[targets];
      if (!values) { c.fail(GL.INVALID_ENUM); return; }
      gl.write(args[targets + 1], type, type === 'i' ? values.map(value => (isColor(what) ? toInteger(value) : Math.round(value))) : values);
    });
  }
}
const toInteger = (value: number): number => Math.round(Math.min(1, Math.max(-1, value)) * INT_MAX);

function registerLights(gl: Registrar): void {
  parameters(gl, 'glLight', 1, ['f', 'i'], (c, [light], name, values) => c.light(light, name, values));
  parameters(gl, 'glLightModel', 0, ['f', 'i'], (c, _, name, values) => c.lightModel(name, values));
  parameters(gl, 'glMaterial', 1, ['f', 'i'], (c, [face], name, values) => c.material(face, name, values), true);
  parameters(gl, 'glFog', 0, ['f', 'i'], (c, _, name, values) => c.fog(name, values));
  getters(gl, 'glGetLight', 1, ['f', 'i'], (c, [which, name]) => {
    const light = c.state.attributes.lighting.lights[which - GL.LIGHT0];
    return light && ({
      [GL.AMBIENT]: light.ambient, [GL.DIFFUSE]: light.diffuse, [GL.SPECULAR]: light.specular, [GL.POSITION]: light.position, [GL.SPOT_DIRECTION]: light.spotDirection,
      [GL.SPOT_EXPONENT]: [light.spotExponent], [GL.SPOT_CUTOFF]: [light.spotCutoff], [GL.CONSTANT_ATTENUATION]: [light.attenuation[0]],
      [GL.LINEAR_ATTENUATION]: [light.attenuation[1]], [GL.QUADRATIC_ATTENUATION]: [light.attenuation[2]],
    } as Record<number, number[]>)[name];
  });
  getters(gl, 'glGetMaterial', 1, ['f', 'i'], (c, [face, name]) => {
    c.keepColorAsMaterial();
    const { front, back } = c.state.attributes.lighting, material = face === GL.FRONT ? front : face === GL.BACK ? back : null;
    return material && ({
      [GL.AMBIENT]: material.ambient, [GL.DIFFUSE]: material.diffuse, [GL.SPECULAR]: material.specular, [GL.EMISSION]: material.emission,
      [GL.SHININESS]: [material.shininess], [GL.COLOR_INDEXES]: material.indexes,
    } as Record<number, number[]>)[name];
  });
  gl.command('glColorMaterial', 'uu', (c: GLContext, face: number, mode: number) => c.colorMaterial(face, mode));
  gl.command('glShadeModel', 'u', (c: GLContext, model: number) => c.shadeModel(model));
}

function registerRasterization(gl: Registrar): void {
  gl.command('glPointSize', 'f', (c: GLContext, size: number) => { if (size > 0) c.set('point', { size }); else c.fail(GL.INVALID_VALUE); });
  gl.command('glLineWidth', 'f', (c: GLContext, width: number) => { if (width > 0) c.set('line', { width }); else c.fail(GL.INVALID_VALUE); });
  gl.command('glLineStipple', 'iu', (c: GLContext, factor: number, pattern: number) => c.set('line', { factor: Math.min(MAX_STIPPLE_FACTOR, Math.max(1, factor)), pattern: pattern & 0xFFFF }));
  gl.command('glPolygonStipple', 'u', (c: GLContext, rows: number[]) => { c.pipeline.changing('other'); c.state.attributes.polygonStipple.rows = rows; }, {
    prepare: ({ state: { unpack } }, [address]) => {
      const { size } = layoutOf(unpack, STIPPLE_SIZE, STIPPLE_SIZE, GL.COLOR_INDEX, GL.BITMAP)!;
      const bits = readValues(gl.emu.memory.slice(address, size), unpack, STIPPLE_SIZE, STIPPLE_SIZE, GL.COLOR_INDEX, GL.BITMAP)!;
      return [Array.from({ length: STIPPLE_SIZE }, (_, y) => bits.subarray(y * STIPPLE_SIZE, (y + 1) * STIPPLE_SIZE).reduce((row, bit) => (row << 1 | bit) >>> 0, 0))];
    },
  });
  gl.direct('glGetPolygonStipple', 'u', ({ state: { pack, attributes: { polygonStipple: { rows } } } }, address) => {
    const { size } = layoutOf(pack, STIPPLE_SIZE, STIPPLE_SIZE, GL.COLOR_INDEX, GL.BITMAP)!, out = gl.emu.memory.slice(address, size);
    writePixels(out, pack, STIPPLE_SIZE, STIPPLE_SIZE, GL.COLOR_INDEX, GL.BITMAP, Float32Array.from({ length: STIPPLE_SIZE * STIPPLE_SIZE }, (_, i) => rows[i >> 5] >>> (31 - (i & 31)) & 1));
    gl.emu.memory.copyFrom(address, out);
  });
  gl.command('glCullFace', 'u', (c: GLContext, cullMode: number) => { if ([GL.FRONT, GL.BACK, GL.FRONT_AND_BACK].includes(cullMode)) c.set('polygon', { cullMode }); else c.fail(GL.INVALID_ENUM); });
  gl.command('glFrontFace', 'u', (c: GLContext, frontFace: number) => { if (frontFace === GL.CW || frontFace === GL.CCW) c.set('polygon', { frontFace }); else c.fail(GL.INVALID_ENUM); });
  gl.command('glPolygonMode', 'uu', (c: GLContext, face: number, mode: number) => {
    if (mode < GL.POINT || mode > GL.FILL || ![GL.FRONT, GL.BACK, GL.FRONT_AND_BACK].includes(face)) { c.fail(GL.INVALID_ENUM); return; }
    c.set('polygon', { ...(face !== GL.BACK && { frontMode: mode }), ...(face !== GL.FRONT && { backMode: mode }) });
  });
  gl.command('glPolygonOffset', 'ff', (c: GLContext, offsetFactor: number, offsetUnits: number) => c.set('polygon', { offsetFactor, offsetUnits }));
  // The extension counts in the depth range instead of in steps of the depth buffer
  gl.command('glPolygonOffsetEXT', 'ff', (c: GLContext, offsetFactor: number, bias: number) => c.set('polygon', { offsetFactor, offsetUnits: bias * 0xFFFFFF }), { extension: true });
}

function registerFragments(gl: Registrar): void {
  const color = (values: number[]): number[] => values.map(clamp);
  gl.command('glAlphaFunc', 'uf', (c: GLContext, alphaFunc: number, ref: number) => { if (isComparison(alphaFunc)) c.set('colorBuffer', { alphaFunc, alphaRef: clamp(ref) }); else c.fail(GL.INVALID_ENUM); });
  gl.command('glBlendFunc', 'uu', (c: GLContext, source: number, destination: number) => c.set('colorBuffer', { source, destination }));
  gl.command('glBlendColorEXT', 'ffff', (c: GLContext, ...values: number[]) => c.set('colorBuffer', { blendColor: color(values) }), { extension: true });
  gl.command('glBlendEquationEXT', 'u', (c: GLContext, equation: number) => c.set('colorBuffer', { equation }), { extension: true });
  gl.command('glLogicOp', 'u', (c: GLContext, logicOp: number) => c.set('colorBuffer', { logicOp }));
  gl.command('glColorMask', 'uuuu', (c: GLContext, ...mask: number[]) => c.set('colorBuffer', { mask: mask.map(flag => (flag & 0xFF) !== 0) }));
  gl.command('glIndexMask', 'u', (c: GLContext, indexMask: number) => c.set('colorBuffer', { indexMask }));
  gl.command('glClearColor', 'ffff', (c: GLContext, ...values: number[]) => c.set('colorBuffer', { clear: color(values) }));
  gl.command('glClearIndex', 'f', (c: GLContext, clearIndex: number) => c.set('colorBuffer', { clearIndex }));
  gl.command('glDrawBuffer', 'u', (c: GLContext, drawBuffer: number) => c.set('colorBuffer', { drawBuffer }));
  gl.command('glDepthFunc', 'u', (c: GLContext, func: number) => { if (isComparison(func)) c.set('depth', { func }); else c.fail(GL.INVALID_ENUM); });
  gl.command('glDepthMask', 'u', (c: GLContext, mask: number) => c.set('depth', { mask: (mask & 0xFF) !== 0 }));
  gl.command('glClearDepth', 'd', (c: GLContext, depth: number) => c.set('depth', { clear: clamp(depth) }));
  gl.command('glStencilFunc', 'uiu', (c: GLContext, func: number, ref: number, valueMask: number) => {
    if (isComparison(func)) c.set('stencil', { func, ref: Math.min(0xFF, Math.max(0, ref)), valueMask }); else c.fail(GL.INVALID_ENUM);
  });
  gl.command('glStencilOp', 'uuu', (c: GLContext, fail: number, depthFail: number, pass: number) => c.set('stencil', { fail, depthFail, pass }));
  gl.command('glStencilMask', 'u', (c: GLContext, writeMask: number) => c.set('stencil', { writeMask }));
  gl.command('glClearStencil', 'i', (c: GLContext, clear: number) => c.set('stencil', { clear: clear & 0xFF }));
  gl.command('glClearAccum', 'ffff', (c: GLContext, ...clear: number[]) => c.set('accum', { clear: clear.map(value => Math.min(1, Math.max(-1, value))) }));
  gl.command('glClear', 'u', (c: GLContext, mask: number) => c.clear(mask));
  gl.command('glHint', 'uu', (c: GLContext, target: number, mode: number) => { c.state.attributes.hint.hints[target] = mode; });
}

function registerLists(gl: Registrar): void {
  gl.direct('glNewList', 'uu', (c, name, mode) => {
    if (!name) c.fail(GL.INVALID_VALUE);
    else if (mode !== GL.COMPILE && mode !== GL.COMPILE_AND_EXECUTE) c.fail(GL.INVALID_ENUM);
    else if (c.lists.recording) c.fail(GL.INVALID_OPERATION);
    else c.lists.begin(name, mode);
  });
  gl.direct('glEndList', '', c => { if (c.lists.recording) c.lists.end(); else c.fail(GL.INVALID_OPERATION); });
  gl.direct('glGenLists', 'i', (c, range) => {
    if (range < 0) c.fail(GL.INVALID_VALUE);
    if (range <= 0) return 0;
    const { lists } = c.state.objects, first = GLObjects.freeNames(lists, range);
    for (let i = 0; i < range; i++) lists.set(first + i, []);
    return first;
  });
  gl.direct('glDeleteLists', 'ui', (c, first, range) => {
    if (range < 0) { c.fail(GL.INVALID_VALUE); return; }
    const { lists } = c.state.objects;
    if (range > lists.size) { for (const name of [...lists.keys()]) if (name >= first && name < first + range) lists.delete(name); }
    else for (let i = 0; i < range; i++) lists.delete(first + i);
  });
  gl.direct('glIsList', 'u', (c, name) => Number(c.state.objects.lists.has(name)));
  gl.command('glListBase', 'u', (c: GLContext, base: number) => { c.state.attributes.list.base = base; });
  gl.command('glCallList', 'u', (c: GLContext, name: number) => c.lists.call(name), { inside: true });
  gl.command('glCallLists', 'iuu', (c: GLContext, names: number[]) => { for (const name of names) c.lists.call(c.state.attributes.list.base + name >>> 0); }, {
    inside: true,
    prepare: (c, [n, type, address]) => {
      const kind = TYPE_OF[type], bytes = type - GL.TWO_BYTES + 2;
      if (n < 0) { c.fail(GL.INVALID_VALUE); return [[]]; }
      if (kind && kind !== 'd') return [gl.readAll(address, kind, n).map(Math.trunc)];
      if (type !== GL.TWO_BYTES && type !== GL.THREE_BYTES && type !== GL.FOUR_BYTES) { c.fail(GL.INVALID_ENUM); return [[]]; }
      // Several bytes for each name, the highest first
      return [Array.from({ length: n }, (_, i) => gl.readAll(address + i * bytes, 'ub', bytes).reduce((name, byte) => name * 0x100 + byte, 0))];
    },
  });
}

function registerQueries(gl: Registrar): void {
  for (const cap of [['glEnable', true], ['glDisable', false]] as const) gl.command(cap[0], 'u', (c: GLContext, name: number) => c.enable(name, cap[1]));
  gl.direct('glIsEnabled', 'u', (c, cap) => {
    const arrays = cap >= GL.VERTEX_ARRAY && cap <= GL.EDGE_FLAG_ARRAY ? query(c, cap)?.values[0] : undefined, enabled = arrays ?? c.isEnabled(cap);
    if (enabled === null) c.fail(GL.INVALID_ENUM);
    return Number(enabled);
  });
  for (const [name, type] of [['glGetBooleanv', 'ub'], ['glGetIntegerv', 'i'], ['glGetFloatv', 'f'], ['glGetDoublev', 'd']] as const) {
    gl.direct(name, 'uu', (c, what, address) => {
      const found = query(c, what);
      if (!found) { c.fail(GL.INVALID_ENUM); return; }
      const { values, scaled } = found;
      gl.write(address, type, type === 'ub' ? values.map(value => Number(value !== 0)) : type === 'i' ? values.map(value => (scaled ? toInteger(value) : Math.round(value))) : values);
    });
  }
  gl.direct('glGetError', '', ({ state }) => { const { error } = state; state.error = GL.NO_ERROR; return error; });
  gl.command('glPushAttrib', 'u', (c: GLContext, mask: number) => c.pushAttributes(mask));
  gl.command('glPopAttrib', '', (c: GLContext) => c.popAttributes());
  gl.direct('glPushClientAttrib', 'u', (c, mask) => { if (!c.state.pushClient(mask)) c.fail(GL.STACK_OVERFLOW); });
  gl.direct('glPopClientAttrib', '', c => { if (!c.state.popClient()) c.fail(GL.STACK_UNDERFLOW); });
  const strings = new Map<string, number>();
  gl.direct('glGetString', 'u', (c, name) => {
    const text = STRINGS[name];
    if (text === undefined) { c.fail(GL.INVALID_ENUM); return 0; }
    let address = strings.get(text);
    if (!address) {
      strings.set(text, address = gl.emu.allocHeap(text.length + 1));
      gl.emu.memory.writeCString(address, text);
    }
    return address;
  });
}
const STRINGS: Record<number, string> = {
  [GL.VENDOR]: 'RetroTick', [GL.RENDERER]: 'WebGL2', [GL.VERSION]: '1.1.0',
  [GL.EXTENSIONS]: ['GL_ARB_multitexture', 'GL_ARB_texture_env_add', 'GL_ARB_texture_env_combine', 'GL_ARB_window_pos', 'GL_EXT_bgra', 'GL_EXT_blend_color', 'GL_EXT_blend_minmax',
    'GL_EXT_blend_subtract', 'GL_EXT_compiled_vertex_array', 'GL_EXT_copy_texture', 'GL_EXT_draw_range_elements', 'GL_EXT_packed_pixels', 'GL_EXT_paletted_texture', 'GL_EXT_polygon_offset',
    'GL_EXT_rescale_normal', 'GL_EXT_shared_texture_palette', 'GL_EXT_subtexture', 'GL_EXT_texture', 'GL_EXT_texture_edge_clamp', 'GL_EXT_texture_env_add', 'GL_EXT_texture_env_combine',
    'GL_EXT_texture_object', 'GL_EXT_vertex_array', 'GL_SGIS_multitexture', 'GL_SGIS_texture_edge_clamp', 'GL_WIN_swap_hint', 'WGL_EXT_swap_control', ''].join(' '),
};

function registerSelection(gl: Registrar): void {
  gl.direct('glRenderMode', 'u', (c, mode) => {
    const buffer = mode === GL.SELECT ? c.hits.selection : mode === GL.FEEDBACK ? c.hits.feedback : null;
    if (!buffer && mode !== GL.RENDER) { c.fail(GL.INVALID_ENUM); return 0; }
    if (buffer && !buffer.address) { c.fail(GL.INVALID_OPERATION); return 0; }
    c.pipeline.flush();
    return c.hits.setMode(mode, (address, values, integers) => gl.write(address, integers ? 'ui' : 'f', values));
  });
  gl.direct('glSelectBuffer', 'iu', (c, size, address) => { if (size < 0) c.fail(GL.INVALID_VALUE); else Object.assign(c.hits.selection, { size, address }); });
  gl.direct('glFeedbackBuffer', 'iuu', ({ hits }, size, type, address) => { Object.assign(hits.feedback, { size, type, address }); });
  const names = (name: string, signature: string, change: (names: number[], value: number) => number): void => gl.command(name, signature, (c: GLContext, value: number) => {
    if (c.state.renderMode !== GL.SELECT) return;
    c.hits.closeHit();
    c.fail(change(c.state.names, value));
  });
  names('glInitNames', '', stack => { stack.length = 0; return 0; });
  names('glPushName', 'u', (stack, name) => (stack.length < MAX_NAMES ? (stack.push(name), 0) : GL.STACK_OVERFLOW));
  names('glPopName', '', stack => (stack.pop() === undefined ? GL.STACK_UNDERFLOW : 0));
  names('glLoadName', 'u', (stack, name) => { if (!stack.length) return GL.INVALID_OPERATION; stack[stack.length - 1] = name; return 0; });
  gl.command('glPassThrough', 'f', (c: GLContext, value: number) => c.hits.passThrough(value));
}

export function registerStateFunctions(gl: Registrar): void {
  registerMatrices(gl);
  registerLights(gl);
  registerRasterization(gl);
  registerFragments(gl);
  registerLists(gl);
  registerQueries(gl);
  registerSelection(gl);
}
