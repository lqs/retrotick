/** OPENGL32.DLL: OpenGL 1.1 with some extensions, drawn with WebGL2 */
import type { Emulator } from '../../emulator';
import { registerPixelFunctions } from './api-pixels';
import { registerStateFunctions } from './api-state';
import { registerVertexFunctions } from './api-vertex';
import * as GL from './constants';
import { GLContext } from './context';
import { GLObjects } from './objects';
import { disposeSurface, getPixelFormat, PIXEL_FORMAT_DOUBLE_BUFFERED, PIXEL_FORMAT_SINGLE_BUFFERED, presentGL, surfaceOf, swapBuffers } from './present';
import { Registrar } from './registrar';
import { GLState } from './state';
import { registerFonts } from './wgl-fonts';

const WGL_SWAP_MAIN_PLANE = 1, FRONT_BUFFERS = [GL.FRONT, GL.FRONT_LEFT, GL.FRONT_AND_BACK];

export function registerOpengl32(emu: Emulator): void {
  const dll = emu.registerDll('OPENGL32.DLL');
  const gl = new Registrar(emu, dll, () => emu.glContext);

  /** The rendering contexts (HGLRC), and the DC that each was last used with */
  const contexts = new Map<number, { context: GLContext; hdc: number }>();
  let currentHglrc = 0, currentHdc = 0, swapInterval = 1;

  const create = (hdc: number): number => {
    if (!emu.getDC(hdc)) return 0;
    try {
      const context = new GLContext(new GLState(new GLObjects()), surfaceOf(emu, hdc)), single = getPixelFormat(emu, hdc) === PIXEL_FORMAT_SINGLE_BUFFERED;
      context.doubleBuffered = !single;
      if (single) context.state.attributes.colorBuffer.drawBuffer = context.state.attributes.pixelMode.readBuffer = GL.FRONT;
      const handle = emu.handles.alloc('glrc', {});
      contexts.set(handle, { context, hdc });
      return handle;
    } catch (e: unknown) {
      console.warn(`[GL] No rendering context: ${e instanceof Error ? e.message : String(e)}`);
      return 0;
    }
  };
  const makeCurrent = (hdc: number, hglrc: number): number => {
    const entry = contexts.get(hglrc);
    if (hglrc && (!entry || !emu.getDC(hdc))) return 0;
    emu.glContext?.pipeline.flush();
    if (entry) {
      const { context } = entry;
      entry.hdc = hdc;
      const surface = surfaceOf(emu, hdc);
      if (context.surface !== surface || emu.glContext !== context) context.use(surface);
      context.sizeMayChange = () => { surfaceOf(emu, hdc); };
    }
    emu.glContext = entry?.context ?? null;
    currentHglrc = hglrc;
    currentHdc = entry ? hdc : 0;
    return 1;
  };
  gl.plain('wglCreateContext', 'u', create);
  gl.plain('wglCreateLayerContext', 'ui', (hdc, layer) => (layer ? 0 : create(hdc)));
  gl.plain('wglMakeCurrent', 'uu', makeCurrent);
  gl.plain('wglDeleteContext', 'u', hglrc => {
    const entry = contexts.get(hglrc);
    if (!entry) return 0;
    if (currentHglrc === hglrc) makeCurrent(0, 0);
    contexts.delete(hglrc);
    emu.handles.free(hglrc);
    const { context: { surface }, hdc } = entry;
    if (![...contexts.values()].some(({ context }) => context.surface === surface)) disposeSurface(emu, hdc, surface);
    return 1;
  });
  gl.plain('wglCopyContext', 'uuu', (from, to, mask) => {
    const source = contexts.get(from)?.context, target = contexts.get(to)?.context;
    if (!source || !target || to === currentHglrc) return 0;
    target.pipeline.changingAll();
    source.state.copyTo(target.state, mask);
    return 1;
  });
  // The second context gets the display lists and textures of the first
  gl.plain('wglShareLists', 'uu', (from, to) => {
    const source = contexts.get(from)?.context, target = contexts.get(to)?.context;
    if (!source || !target) return 0;
    target.pipeline.changingAll();
    target.state.objects = source.state.objects;
    return 1;
  });
  gl.plain('wglGetCurrentContext', '', () => currentHglrc);
  gl.plain('wglGetCurrentDC', '', () => currentHdc);
  gl.plain('wglGetProcAddress', 'u', address => {
    const name = address ? emu.memory.readCString(address) : '';
    return gl.extensions.has(name) ? emu._kernelGetProcThunk?.('OPENGL32.DLL', name) ?? 0 : 0;
  });

  // There are no layers besides the main plane
  gl.plain('wglDescribeLayerPlane', 'uiiuu', () => 0);
  gl.plain('wglSetLayerPaletteEntries', 'uiiiu', () => 0);
  gl.plain('wglGetLayerPaletteEntries', 'uiiiu', () => 0);
  gl.plain('wglRealizeLayerPalette', 'uii', () => 0);
  gl.plain('wglSwapLayerBuffers', 'uu', (hdc, planes) => (planes & WGL_SWAP_MAIN_PLANE ? swapBuffers(emu, hdc, 8) : 0));
  // What GDI32.DLL has is here by another name, too
  for (const [name, count] of [['ChoosePixelFormat', 2], ['DescribePixelFormat', 4], ['SetPixelFormat', 3], ['GetPixelFormat', 1], ['SwapBuffers', 1]] as const) {
    dll.register(`wgl${name}`, count, () => emu.apiDefs.get(`GDI32.DLL:${name}`)!.handler(emu));
  }
  gl.direct('wglSwapIntervalEXT', 'i', (_, interval) => { if (interval < 0) return 0; swapInterval = interval; return 1; }, { extension: true });
  gl.direct('wglGetSwapIntervalEXT', '', () => swapInterval, { extension: true });
  gl.direct('glAddSwapHintRectWIN', 'iiii', () => undefined, { extension: true });

  registerVertexFunctions(gl);
  registerStateFunctions(gl);
  registerPixelFunctions(gl);
  registerFonts(gl);

  // Drawing is seen at once when there is no back buffer, or when the program draws to the front one
  const show = (c: GLContext): void => {
    const front = FRONT_BUFFERS.includes(c.state.attributes.colorBuffer.drawBuffer);
    if (front || getPixelFormat(emu, currentHdc) !== PIXEL_FORMAT_DOUBLE_BUFFERED) presentGL(emu, currentHdc, false);
  };
  gl.direct('glFlush', '', show);
  gl.direct('glFinish', '', show);
}
