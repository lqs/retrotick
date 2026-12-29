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
  revision: number;        // counts changes of the pixels
  dc: { handle: number; before: ImageData } | null;
}

export interface DirectDraw { identity: Identity; primary: Surface | null }

/** An object as seen through one of its interface versions */
export interface View<T> { object: T; version: number }

export interface Context {
  emu: Emulator;
  display: Display;
  objects: Set<DirectDraw>;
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
