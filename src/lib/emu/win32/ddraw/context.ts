import type { Emulator } from '../../emulator';
import type { ComClass, Identity } from '../com-class';
import type { Display } from './display';
import type { PaletteColors, PixelBuffer, Rect } from './pixels';

export interface Palette { colors: PaletteColors; caps: number; references: number }

export interface Clipper { hwnd: number; rects: Rect[] | null; references: number }

export interface Surface extends PixelBuffer {
  identity: Identity;
  owner: DirectDraw;
  caps: number;
  isPrimary: boolean;
  ownsPixels: boolean;
  attached: Surface[];     // for flip chains the next buffer
  sourceKey?: number;
  destKey?: number;
  palette: number;         // interface address, or 0
  clipper: number;         // interface address, or 0
  lockedArea: Rect | null;
  lockedForReading?: boolean;
  revision: number;        // counts changes of the pixels
  picture: Picture | null; // what the graphics processor has of it
  container: Surface | null; // the surface that this one was created with, as a back buffer or mipmap level
  dc: { handle: number; before: ImageData } | null;
}

/** A surface's pixels as a texture; `newer` tells where they changed last */
export interface Picture { texture: WebGLTexture; width: number; height: number; newer: 'memory' | 'gpu' | null }

/** What the graphics processor does with surfaces once a Direct3D device draws on them */
export interface PictureStore {
  /** Bring the pixels to memory before the processor reads them */
  toMemory(surface: Surface): void;
  /** Fill areas; false when it is better done in memory */
  fill(surface: Surface, areas: Rect[], value: number): boolean;
  copy(dst: Surface, to: Rect, src: Surface, from: Rect, clip: Rect[], options: { sourceKey?: number; destKey?: number; mirrorX?: boolean; mirrorY?: boolean }): boolean;
  /** Draw an area on a canvas; false when memory has the picture */
  show(surface: Surface, area: Rect, to: NonNullable<Emulator['canvasCtx']>, x: number, y: number): boolean;
  forget(surface: Surface): void;
}

export interface DirectDraw { identity: Identity; primary: Surface | null }

/** An object as seen through one of its interface versions */
export interface View<T> { object: T; version: number }

export interface Context {
  emu: Emulator;
  display: Display;
  objects: Set<DirectDraw>;
  pictures: PictureStore | null;
  /** Counts changes of palettes */
  paletteRevision: number;
  directDraws: ComClass<View<DirectDraw>>;
  surfaces: ComClass<View<Surface>>;
  textures: ComClass<Surface>;
  /** The IDirect3D3 interface of a DirectDraw object */
  direct3dOf(object: DirectDraw): number;
  palettes: ComClass<Palette>;
  clippers: ComClass<Clipper>;
}

/** Address of the interface that shows `object` in the given version */
export function addressOf<T extends { identity: Identity }>(type: ComClass<View<T>>, object: T, version: number): number {
  const { addresses } = object.identity;
  let address = addresses.get(version);
  if (address === undefined) addresses.set(version, address = type.create({ object, version }));
  return address;
}

/** Before the pixels in memory are read or partly changed */
export function beforeAccess(ctx: Context, surface: Surface): void {
  if (surface.picture) ctx.pictures?.toMemory(surface);
}

/** After the pixels in memory were changed */
export function pixelsChanged(surface: Surface): void {
  surface.revision++;
  if (surface.picture) surface.picture.newer = 'memory';
}
