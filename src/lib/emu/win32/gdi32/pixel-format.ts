import type { Emulator } from '../../emulator';
import { getPixelFormat, presentGL, setPixelFormat, PIXEL_FORMAT_DOUBLE_BUFFERED, PIXEL_FORMAT_SINGLE_BUFFERED } from '../gl-present';

const SIZEOF_PIXELFORMATDESCRIPTOR = 40;
const PFD_DOUBLEBUFFER = 0x1, PFD_DRAW_TO_WINDOW = 0x4, PFD_DRAW_TO_BITMAP = 0x8, PFD_SUPPORT_OPENGL = 0x20;
const PFD_DOUBLEBUFFER_DONTCARE = 0x40000000;

export function registerPixelFormat(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  gdi32.register('ChoosePixelFormat', 2, () => {
    const descriptor = emu.readArg(1);
    const flags = descriptor ? emu.memory.readU32(descriptor + 4) : PFD_DOUBLEBUFFER;
    return flags & (PFD_DOUBLEBUFFER | PFD_DOUBLEBUFFER_DONTCARE) ? PIXEL_FORMAT_DOUBLE_BUFFERED : PIXEL_FORMAT_SINGLE_BUFFERED;
  });

  // Both formats are 32-bit RGBA and support OpenGL. The answer is the number of formats.
  gdi32.register('DescribePixelFormat', 4, () => {
    const format = emu.readArg(1), size = emu.readArg(2), descriptor = emu.readArg(3);
    if (descriptor && size >= SIZEOF_PIXELFORMATDESCRIPTOR) {
      const { memory } = emu;
      for (let i = 0; i < SIZEOF_PIXELFORMATDESCRIPTOR; i += 4) memory.writeU32(descriptor + i, 0);
      memory.writeU16(descriptor, SIZEOF_PIXELFORMATDESCRIPTOR);
      memory.writeU16(descriptor + 2, 1);                                      // nVersion
      memory.writeU32(descriptor + 4, PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL
        | (format === PIXEL_FORMAT_SINGLE_BUFFERED ? PFD_DRAW_TO_BITMAP : PFD_DOUBLEBUFFER));
      memory.writeU8(descriptor + 9, 32);                                      // cColorBits
      memory.writeU8(descriptor + 10, 8); memory.writeU8(descriptor + 11, 16); // red bits/shift
      memory.writeU8(descriptor + 12, 8); memory.writeU8(descriptor + 13, 8);  // green bits/shift
      memory.writeU8(descriptor + 14, 8);                                      // blue bits
      memory.writeU8(descriptor + 16, 8); memory.writeU8(descriptor + 17, 24); // alpha bits/shift
      memory.writeU8(descriptor + 23, 24);                                     // cDepthBits
      memory.writeU8(descriptor + 24, 8);                                      // cStencilBits
    }
    return PIXEL_FORMAT_SINGLE_BUFFERED;
  });

  gdi32.register('SetPixelFormat', 3, () => setPixelFormat(emu, emu.readArg(0), emu.readArg(1)) ? 1 : 0);
  gdi32.register('GetPixelFormat', 1, () => getPixelFormat(emu, emu.readArg(0)));
  gdi32.register('SwapBuffers', 1, () => { presentGL(emu, emu.readArg(0), true); return 1; });
}
