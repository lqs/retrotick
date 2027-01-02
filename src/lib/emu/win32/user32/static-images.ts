// Icons and bitmaps in static controls: named by the window text at creation, or set with a message

import type { Emulator } from '../../emulator';
import type { BitmapInfo } from '../gdi32/types';
import { IMAGE_BITMAP, IMAGE_CURSOR, IMAGE_ICON, SS_BITMAP, SS_CENTERIMAGE, SS_ICON, SS_REALSIZECONTROL, SS_RIGHTJUST, SS_TYPEMASK } from '../types';
import { classNameOf } from './_helpers';
import { loadIconImage, type IconInfo } from './icon';
import type { WindowInfo } from './types';

const ORDINAL_MARK = '\uFFFF';
const DEFAULT_ICON_SIZE = 32;

const typeOf = ({ style }: WindowInfo): number => style & SS_TYPEMASK;

function sizeOf(emu: Emulator, handle: number): { width: number; height: number } | null {
  const info = emu.handles.get<BitmapInfo & IconInfo>(handle);
  if (!info) return null;
  const { width = DEFAULT_ICON_SIZE, height = DEFAULT_ICON_SIZE } = info.image ?? info;
  return { width, height };
}

/** Gives a static control its image and the size of it; returns the image it had */
export function setStaticImage(emu: Emulator, wnd: WindowInfo, handle: number): number {
  const old = wnd.hImage ?? 0, size = handle ? sizeOf(emu, handle) : null;
  wnd.hImage = handle;
  if (size && !(wnd.style & (SS_CENTERIMAGE | SS_REALSIZECONTROL))) {
    if (wnd.style & SS_RIGHTJUST) {
      wnd.x += wnd.width - size.width;
      wnd.y += wnd.height - size.height;
    }
    Object.assign(wnd, size);
  }
  emu.notifyControlOverlays();
  return old;
}

/** STM_SETIMAGE: a control takes only the kind of image that its style names */
export function setStaticImageOfType(emu: Emulator, wnd: WindowInfo, type: number, handle: number): number {
  const wanted = type === IMAGE_BITMAP ? SS_BITMAP : type === IMAGE_ICON || type === IMAGE_CURSOR ? SS_ICON : typeOf(wnd);
  return wanted === typeOf(wnd) ? setStaticImage(emu, wnd, handle) : 0;
}

function loadBitmap(emu: Emulator, instance: number, name: number | string): number {
  const ofLibrary = instance !== 0 && instance !== emu.pe.imageBase;
  if (typeof name === 'string') return emu.loadBitmapResourceByName(name, instance);
  return (ofLibrary && emu.loadBitmapResourceFromModule(instance, name)) || emu.loadBitmapResource(name);
}

/** Loads the image that a new static control names: a number, "#number", or the name of a resource */
export function loadStaticImage(emu: Emulator, wnd: WindowInfo, instance: number, name: number | string): void {
  const type = typeOf(wnd);
  if (!name || (type !== SS_ICON && type !== SS_BITMAP) || (wnd.classInfo.baseClassName ?? classNameOf(wnd)).toUpperCase() !== 'STATIC') return;
  const id = typeof name !== 'string' ? name
    : name.startsWith(ORDINAL_MARK) ? name.charCodeAt(1)
    : /^#\d+$/.test(name) ? parseInt(name.slice(1), 10) : name;
  if (type === SS_BITMAP) {
    const bitmap = loadBitmap(emu, instance, id);
    if (bitmap) setStaticImage(emu, wnd, bitmap);
    return;
  }
  const image = loadIconImage(emu, instance, 'cursor', id) ?? loadIconImage(emu, instance, 'icon', id);
  if (image) setStaticImage(emu, wnd, emu.handles.alloc('icon', { image } satisfies IconInfo));
}
