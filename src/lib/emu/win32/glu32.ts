import type { Emulator } from '../emulator';
import * as GL from './opengl/constants';
import type { GLContext } from './opengl/context';
import { mat4Inverse, mat4LookAt, mat4Multiply, mat4Ortho, mat4Perspective, mat4Scale, mat4Translate, transform } from './opengl/matrix';
import { layoutOf, readColors, readValues, transferredColors, writePixels } from './opengl/pixels';
import { registerQuadrics } from './opengl/quadrics';
import { Registrar } from './opengl/registrar';
import { MAX_TEXTURE_SIZE, packedStore, plainTransfer } from './opengl/textures';

const GLU_INVALID_ENUM = 100900, GLU_INVALID_VALUE = 100901, GLU_OUT_OF_MEMORY = 100902, GLU_VERSION = 100800, GLU_EXTENSIONS = 100801, GL_OUT_OF_MEMORY = 0x0505;
const ERRORS: Record<number, string> = {
  [GL.NO_ERROR]: 'no error', [GL.INVALID_ENUM]: 'invalid enumerant', [GL.INVALID_VALUE]: 'invalid value', [GL.INVALID_OPERATION]: 'invalid operation',
  [GL.STACK_OVERFLOW]: 'stack overflow', [GL.STACK_UNDERFLOW]: 'stack underflow', [GL_OUT_OF_MEMORY]: 'out of memory',
  [GLU_INVALID_ENUM]: 'invalid enumerant', [GLU_INVALID_VALUE]: 'invalid value', [GLU_OUT_OF_MEMORY]: 'out of memory',
};

/** Another size for a picture of `parts` values per pixel: the average of what each new pixel covers, or values between the old ones */
function resize(from: Float32Array, parts: number, width: number, height: number, toWidth: number, toHeight: number): Float32Array {
  const out = new Float32Array(toWidth * toHeight * parts);
  /** The old pixels that go into a new one, with their weights */
  const reach = (i: number, size: number, toSize: number): [number, number][] => {
    const scale = size / toSize;
    if (scale <= 1) {
      const at = Math.min(size - 1, Math.max(0, (i + 0.5) * scale - 0.5)), low = Math.floor(at), part = at - low;
      return part ? [[low, 1 - part], [low + 1, part]] : [[low, 1]];
    }
    const start = i * scale, end = start + scale, list: [number, number][] = [];
    for (let at = Math.floor(start); at < Math.min(size, Math.ceil(end)); at++) list.push([at, (Math.min(end, at + 1) - Math.max(start, at)) / scale]);
    return list;
  };
  const columns = Array.from({ length: toWidth }, (_, x) => reach(x, width, toWidth));
  for (let y = 0; y < toHeight; y++) {
    for (const [fromY, weightY] of reach(y, height, toHeight)) {
      for (let x = 0; x < toWidth; x++) {
        for (const [fromX, weightX] of columns[x]) for (let c = 0; c < parts; c++) out[(y * toWidth + x) * parts + c] += from[(fromY * width + fromX) * parts + c] * weightX * weightY;
      }
    }
  }
  return out;
}

export function registerGlu32(emu: Emulator): void {
  const glu = new Registrar(emu, emu.registerDll('GLU32.DLL'), () => emu.glContext), { memory } = emu;

  glu.command('gluPerspective', 'dddd', (c: GLContext, fovy: number, aspect: number, near: number, far: number) => c.multiply(mat4Perspective(fovy, aspect, near, far)));
  glu.command('gluOrtho2D', 'dddd', (c: GLContext, left: number, right: number, bottom: number, top: number) => c.multiply(mat4Ortho(left, right, bottom, top, -1, 1)));
  glu.command('gluLookAt', 'ddddddddd', (c: GLContext, ...v: Parameters<typeof mat4LookAt>) => c.multiply(mat4LookAt(...v)));
  glu.command('gluPickMatrix', 'ddddu', (c: GLContext, x: number, y: number, width: number, height: number, [left, bottom, viewWidth, viewHeight]: number[]) => {
    if (width <= 0 || height <= 0) return;
    const moved = mat4Translate(c.state.matrices.top, (viewWidth - 2 * (x - left)) / width, (viewHeight - 2 * (y - bottom)) / height, 0);
    c.loadMatrix(mat4Scale(moved, viewWidth / width, viewHeight / height, 1));
  }, { prepare: (_, [x, y, width, height, viewport]) => [x, y, width, height, glu.readAll(viewport, 'i', 4)] });

  const matrix = (address: number): Float32Array => Float32Array.from(glu.readAll(address, 'd', 16));
  glu.plain('gluProject', 'ddduuuuuu', (x, y, z, model, projection, viewport, toX, toY, toZ) => {
    const [cx, cy, cz, cw] = transform(matrix(projection), transform(matrix(model), [x, y, z, 1])), [left, bottom, width, height] = glu.readAll(viewport, 'i', 4);
    if (!cw) return 0;
    glu.write(toX, 'd', [left + width * (cx / cw + 1) / 2]);
    glu.write(toY, 'd', [bottom + height * (cy / cw + 1) / 2]);
    glu.write(toZ, 'd', [(cz / cw + 1) / 2]);
    return 1;
  });
  glu.plain('gluUnProject', 'ddduuuuuu', (x, y, z, model, projection, viewport, toX, toY, toZ) => {
    const inverse = mat4Inverse(mat4Multiply(matrix(projection), matrix(model))), [left, bottom, width, height] = glu.readAll(viewport, 'i', 4);
    if (!inverse) return 0;
    const [ox, oy, oz, ow] = transform(inverse, [(x - left) / width * 2 - 1, (y - bottom) / height * 2 - 1, z * 2 - 1, 1]);
    if (!ow) return 0;
    [[toX, ox], [toY, oy], [toZ, oz]].forEach(([address, value]) => glu.write(address, 'd', [value / ow]));
    return 1;
  });

  const strings = new Map<string, number>();
  const textAt = (text: string, wide = false): number => {
    const key = `${wide}${text}`;
    let address = strings.get(key);
    if (!address) {
      strings.set(key, address = emu.allocHeap((text.length + 1) * 2));
      if (wide) memory.writeUTF16String(address, text); else memory.writeCString(address, text);
    }
    return address;
  };
  glu.plain('gluErrorString', 'u', error => (ERRORS[error] === undefined ? 0 : textAt(ERRORS[error])));
  glu.plain('gluErrorUnicodeStringEXT', 'u', error => (ERRORS[error] === undefined ? 0 : textAt(ERRORS[error], true)));
  glu.plain('gluGetString', 'u', name => (name === GLU_VERSION ? textAt('1.2') : name === GLU_EXTENSIONS ? textAt('GL_EXT_bgra') : 0));

  // gluScaleImage(format, widthIn, heightIn, typeIn, dataIn, widthOut, heightOut, typeOut, dataOut)
  glu.direct('gluScaleImage', 'uiiuuiiuu', ({ state: { pack, unpack } }, format, width, height, type, from, toWidth, toHeight, toType, to) => {
    const layout = layoutOf(unpack, width, height, format, type), target = layoutOf(pack, toWidth, toHeight, format, toType);
    if (width < 0 || height < 0 || toWidth < 0 || toHeight < 0) return GLU_INVALID_VALUE;
    if (!layout || !target) return GLU_INVALID_ENUM;
    const data = memory.slice(from, layout.size), single = format === GL.COLOR_INDEX || format === GL.STENCIL_INDEX || format === GL.DEPTH_COMPONENT;
    const values = single ? readValues(data, unpack, width, height, format, type)!
      : transferredColors(new Uint8Array(readColors(data, unpack, width, height, format, type, plainTransfer, new Map())!.buffer), null, new Map());
    const scaled = resize(values, single ? 1 : 4, width, height, toWidth, toHeight), out = memory.slice(to, target.size);
    // writePixels adds the three colours up for luminance, as glReadPixels does
    if (format === GL.LUMINANCE || format === GL.LUMINANCE_ALPHA) for (let i = 0; i < scaled.length; i += 4) scaled[i + 1] = scaled[i + 2] = 0;
    writePixels(out, pack, toWidth, toHeight, format, toType, scaled);
    memory.copyFrom(to, out);
    return 0;
  });

  /** All levels of a texture from one picture, whose sizes become powers of two */
  const mipmaps = (c: GLContext, target: number, internalFormat: number, width: number, height: number, format: number, type: number, address: number): number => {
    const { state: { unpack } } = c, layout = layoutOf(unpack, width, height, format, type), power = (size: number): number => Math.min(MAX_TEXTURE_SIZE, 2 ** Math.round(Math.log2(size)));
    if (width < 1 || height < 1) return GLU_INVALID_VALUE;
    if (!layout || format === GL.COLOR_INDEX) return GLU_INVALID_ENUM;
    const colors = readColors(memory.slice(address, layout.size), unpack, width, height, format, type, plainTransfer, new Map());
    if (!colors) return GLU_INVALID_ENUM;
    let toWidth = power(width), toHeight = target === GL.TEXTURE_1D ? 1 : power(height), picture = Float32Array.from(colors);
    if (toWidth !== width || toHeight !== height) picture = resize(picture, 4, width, height, toWidth, toHeight) as typeof picture;
    for (let level = 0; ; level++) {
      const size = { width: toWidth, height: toHeight }, data = Uint8Array.from(picture, value => Math.round(value)), at = level;
      c.submit(() => c.fail(c.textures.image(target, at, internalFormat, 0, { ...size, format: GL.RGBA, type: GL.UNSIGNED_BYTE, data, store: packedStore })));
      if (toWidth === 1 && toHeight === 1) return 0;
      const nextWidth = Math.max(1, toWidth >> 1), nextHeight = Math.max(1, toHeight >> 1);
      picture = resize(picture, 4, toWidth, toHeight, nextWidth, nextHeight) as typeof picture;
      toWidth = nextWidth;
      toHeight = nextHeight;
    }
  };
  glu.direct('gluBuild2DMipmaps', 'uiiiuuu', (c, target, internal, width, height, format, type, address) => mipmaps(c, target, internal, width, height, format, type, address));
  glu.direct('gluBuild1DMipmaps', 'uiiuuu', (c, target, internal, width, format, type, address) => mipmaps(c, target, internal, width, 1, format, type, address));

  registerQuadrics(glu);
}
