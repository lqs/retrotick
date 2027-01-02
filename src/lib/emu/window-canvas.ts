import type { Emulator } from './emulator';

// The canvases that windows are drawn on.
//
// GDI programs combine pixels with those that are there (icons with masks, XOR lines), and reading these back from the
// graphics processor takes milliseconds each time. So their windows are in memory, like their bitmaps. Programs that show
// pictures of the graphics processor have windows there, as such a picture would have to be read back to get into memory.

const LIBRARIES_3D = /^(OPENGL32|DDRAW|DDRAWEX|D3D\w*|AMSTREAM)(\.DLL)?$/i;

const with3D = new WeakSet<Emulator>();

/** A program uses a library that the emulator implements */
export function noteLibrary(emu: Emulator, name: string): void {
  if (LIBRARIES_3D.test(name)) with3D.add(emu);
}

/** The context of a window's canvas. Its place is decided by the first call, before the program draws */
export function windowContext(emu: Emulator, canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const ctx = canvas.getContext('2d', { willReadFrequently: !with3D.has(emu) });
  if (ctx) ctx.imageSmoothingEnabled = false;
  return ctx;
}
