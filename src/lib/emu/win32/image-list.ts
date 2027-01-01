import type { Emulator } from '../emulator';
import { combineMask, type IconImage } from '../../pe/decode-icon';
import { dibSectionPixels } from '../emu-window';
import type { BitmapInfo, DCInfo } from './gdi32/types';
import { inPixels, sizeInPixels, toDrawing } from './gdi32/scaling';
import { drawIcon, imageFromBitmaps, type IconInfo } from './user32/icon';

const ILD_BLEND25 = 2, ILD_BLEND50 = 4, ILD_MASK = 0x10, ILD_OVERLAYMASK = 0x0F00;
const CLR_DEFAULT = 0xFF000000, CLR_NONE = 0xFFFFFFFF, NO_COLOR = CLR_NONE;
const ILC_COLORMASK = 0xFE, ILC_COLOR32 = 0x20;
const IMAGE_BITMAP = 0, SIZEOF_IMAGEINFO = 32, IMAGE_RECT = 16;

export interface ImageList {
  cx: number;
  cy: number;
  pictures: IconImage[];
  /** The same as addresses for the page */
  images: (string | undefined)[];
  background: number;
  overlays: number[];
  /** Pictures with 32 bits per pixel keep their transparency */
  alpha?: boolean;
}

export const createImageList = (emu: Emulator, cx: number, cy: number, alpha = false): number =>
  emu.handles.alloc('imagelist', { cx, cy, pictures: [], images: [], background: CLR_NONE, overlays: [], alpha } satisfies ImageList);

export const imageList = (emu: Emulator, handle: number): ImageList | null => emu.handles.get<ImageList>(handle) ?? null;

function toUrl({ width, height, pixels }: IconImage): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const canvas = Object.assign(document.createElement('canvas'), { width, height }), ctx = canvas.getContext('2d');
  if (!ctx || !canvas.toDataURL) return undefined;
  const data = ctx.createImageData(width, height);
  data.data.set(pixels);
  ctx.putImageData(data, 0, 0);
  return canvas.toDataURL();
}

function put(list: ImageList, picture: IconImage, at = -1): number {
  const index = at < 0 ? list.pictures.length : at;
  list.pictures[index] = picture;
  list.images[index] = toUrl(picture);
  return index;
}

function part(image: IconImage, left: number, width: number, height: number): IconImage {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < Math.min(height, image.height); y++) {
    const from = (y * image.width + left) * 4;
    pixels.set(image.pixels.subarray(from, from + Math.min(width, image.width - left) * 4), y * width * 4);
  }
  return { width, height, hotspotX: 0, hotspotY: 0, pixels, inverted: null };
}

/** Transparency of the pixels of a DIB section, bottom line first unless it is top-down; null when it has none */
function alphaOf(emu: Emulator, { dibBitsPtr, dibBpp, dibTopDown, width, height }: BitmapInfo): Uint8Array | null {
  if (!dibBitsPtr || dibBpp !== 32) return null;
  const raw = emu.memory.slice(dibBitsPtr, width * height * 4), alpha = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) alpha[y * width + x] = raw[((dibTopDown ? y : height - 1 - y) * width + x) * 4 + 3];
  return alpha.some(value => value) ? alpha : null;
}

/** Add the pictures that stand side by side in a bitmap; its transparent color may be that of the first pixel */
export function addBitmap(emu: Emulator, list: ImageList, handle: number, mask: number, transparent = NO_COLOR, replace = -1): number {
  const bitmap = emu.handles.get<BitmapInfo>(handle), maskBitmap = emu.handles.get<BitmapInfo>(mask);
  if (!bitmap?.ctx) return -1;
  let strip: IconImage;
  const alpha = list.alpha ? alphaOf(emu, bitmap) : null;
  if (!alpha && maskBitmap?.ctx) strip = imageFromBitmaps(emu, maskBitmap, bitmap, 0, 0);
  else {
    const { width, height } = bitmap, source = dibSectionPixels(emu, bitmap) ?? bitmap.ctx.getImageData(0, 0, width, height);
    const pixels = source.data.slice(), colorAt = (at: number) => pixels[at] | pixels[at + 1] << 8 | pixels[at + 2] << 16;
    const clear = transparent === CLR_DEFAULT ? colorAt(0) : transparent;
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = alpha ? alpha[i >> 2] : 255;
    strip = { width, height, hotspotX: 0, hotspotY: 0, pixels, inverted: null };
    if (!alpha && clear !== NO_COLOR) strip = combineMask({ ...strip, pixels: pixels.map((value, i) => (i % 4 < 3 && colorAt(i - i % 4) === clear ? 0 : value)) },
      (x, y) => colorAt((y * width + x) * 4) === clear);
  }
  const first = replace < 0 ? list.pictures.length : replace;
  for (let i = 0; i < (replace < 0 ? Math.max(1, Math.floor(strip.width / list.cx)) : 1); i++) put(list, part(strip, i * list.cx, list.cx, list.cy), first + i);
  return first;
}

export function drawPicture(ctx: DCInfo['ctx'], picture: IconImage, x: number, y: number, width = picture.width, height = picture.height): void {
  const canvas = new OffscreenCanvas(picture.width, picture.height), own = canvas.getContext('2d')!;
  const data = own.createImageData(picture.width, picture.height);
  data.data.set(picture.pixels);
  own.putImageData(data, 0, 0);
  ctx.drawImage(canvas, x, y, width, height);
}

function draw(emu: Emulator, handle: number, index: number, hdc: number, x: number, y: number, dx: number, dy: number, background: number, style: number): number {
  const list = imageList(emu, handle), picture = list?.pictures[index], dc = emu.getDC(hdc);
  if (!list || !picture || !dc) return 0;
  const at = toDrawing(dc, x, y), size = sizeInPixels(dc, dx || list.cx, dy || list.cy);
  return inPixels(dc, () => drawAt(emu, dc, list, picture, hdc, at.x, at.y, size.x, size.y, background, style));
}

function drawAt(emu: Emulator, dc: DCInfo, list: ImageList, picture: IconImage, hdc: number, x: number, y: number, width: number, height: number, background: number, style: number): number {
  const back = background === CLR_DEFAULT ? list.background : background;
  if (back !== CLR_NONE && !(style & 1)) {
    dc.ctx.fillStyle = `rgb(${back & 0xFF},${back >> 8 & 0xFF},${back >> 16 & 0xFF})`;
    dc.ctx.fillRect(x, y, width, height);
  }
  let shown = picture;
  if (style & ILD_MASK) shown = { ...picture, pixels: picture.pixels.map((value, i) => (i % 4 < 3 ? (picture.pixels[i | 3] ? 0 : 255) : 255)) };
  dc.ctx.save();
  if (style & (ILD_BLEND25 | ILD_BLEND50)) dc.ctx.globalAlpha = style & ILD_BLEND25 ? 0.75 : 0.5;
  // As an icon, so that the pixels of DIB sections in the memory of the program change too
  const icon = emu.handles.alloc('icon', { image: shown } satisfies IconInfo);
  drawIcon(emu, hdc, x, y, icon, width, height);
  emu.handles.free(icon);
  dc.ctx.restore();
  const overlay = list.pictures[list.overlays[(style & ILD_OVERLAYMASK) >> 8]];
  return overlay ? drawAt(emu, dc, list, overlay, hdc, x, y, width, height, CLR_NONE, 1) : 1;
}

export function registerImageList(emu: Emulator): void {
  const comctl32 = emu.registerDll('COMCTL32.DLL'), { memory } = emu;
  const arg = (i: number) => emu.readArg(i), theList = () => imageList(emu, arg(0));

  comctl32.register('ImageList_Create', 5, () => createImageList(emu, arg(0), arg(1), (arg(2) & ILC_COLORMASK) === ILC_COLOR32));
  comctl32.register('ImageList_Duplicate', 1, () => {
    const list = theList();
    return list ? emu.handles.alloc('imagelist', { ...list, pictures: [...list.pictures], images: [...list.images], overlays: [...list.overlays] } satisfies ImageList) : 0;
  });
  comctl32.register('ImageList_Destroy', 1, () => {
    if (!theList()) return 0;
    emu.handles.free(arg(0));
    return 1;
  });
  comctl32.register('ImageList_GetImageCount', 1, () => theList()?.pictures.length ?? 0);
  comctl32.register('ImageList_SetImageCount', 2, () => {
    const list = theList(), count = arg(1);
    if (!list) return 0;
    list.pictures.length = list.images.length = Math.min(list.pictures.length, count);
    while (list.pictures.length < count) put(list, { width: list.cx, height: list.cy, hotspotX: 0, hotspotY: 0, pixels: new Uint8ClampedArray(list.cx * list.cy * 4), inverted: null });
    return 1;
  });
  const add = (list: ImageList | null, bitmap: number, mask: number, color?: number, at?: number) => (list ? addBitmap(emu, list, bitmap, mask, color, at) : -1);
  comctl32.register('ImageList_Add', 3, () => add(theList(), arg(1), arg(2)));
  comctl32.register('ImageList_AddMasked', 3, () => add(theList(), arg(1), 0, arg(2)));
  comctl32.register('ImageList_Replace', 4, () => (theList()?.pictures[arg(1)] && add(theList(), arg(2), arg(3), undefined, arg(1)) >= 0 ? 1 : 0));
  comctl32.register('ImageList_ReplaceIcon', 3, () => { // (list, index or -1, icon)
    const list = theList(), image = emu.handles.get<IconInfo>(arg(2))?.image, at = arg(1) | 0;
    if (!list || at >= list.pictures.length) return -1;
    const canvas = new OffscreenCanvas(list.cx, list.cy), ctx = canvas.getContext('2d')!;
    if (image) drawPicture(ctx, image, 0, 0, list.cx, list.cy);
    return put(list, { width: list.cx, height: list.cy, hotspotX: 0, hotspotY: 0, pixels: ctx.getImageData(0, 0, list.cx, list.cy).data, inverted: null }, at);
  });
  comctl32.register('ImageList_Remove', 2, () => {
    const list = theList(), index = arg(1) | 0;
    if (!list || index >= list.pictures.length) return 0;
    for (const all of [list.pictures, list.images]) if (index < 0) all.length = 0; else all.splice(index, 1);
    return 1;
  });
  const copyIcon = (picture?: IconImage) => (picture ? emu.handles.alloc('icon', { image: picture } satisfies IconInfo) : 0);
  comctl32.register('ImageList_GetIcon', 3, () => copyIcon(theList()?.pictures[arg(1)]));
  comctl32.register('ImageList_Copy', 5, () => { // (to, index, from, index, flags); 1 exchanges the two
    const to = theList(), from = imageList(emu, arg(2)), [target, source] = [arg(1), arg(3)];
    if (!to || !from || !to.pictures[target] || !from.pictures[source]) return 0;
    const before = to.pictures[target];
    put(to, from.pictures[source], target);
    if (arg(4) & 1) put(from, before, source);
    return 1;
  });
  comctl32.register('ImageList_SetOverlayImage', 3, () => {
    const list = theList();
    if (!list) return 0;
    list.overlays[arg(2)] = arg(1);
    return 1;
  });
  comctl32.register('ImageList_SetBkColor', 2, () => {
    const list = theList(), before = list?.background ?? CLR_NONE;
    if (list) list.background = arg(1);
    return before;
  });
  comctl32.register('ImageList_GetBkColor', 1, () => theList()?.background ?? CLR_NONE);
  comctl32.register('ImageList_Draw', 6, () => // (list, index, dc, x, y, style)
    draw(emu, arg(0), arg(1) | 0, arg(2), arg(3) | 0, arg(4) | 0, 0, 0, CLR_DEFAULT, arg(5)));
  comctl32.register('ImageList_DrawEx', 10, () => // (list, index, dc, x, y, dx, dy, background, foreground, style)
    draw(emu, arg(0), arg(1) | 0, arg(2), arg(3) | 0, arg(4) | 0, arg(5), arg(6), arg(7), arg(9)));
  comctl32.register('ImageList_GetIconSize', 3, () => {
    const list = theList();
    if (!list || !arg(1) || !arg(2)) return 0;
    memory.writeU32(arg(1), list.cx);
    memory.writeU32(arg(2), list.cy);
    return 1;
  });
  comctl32.register('ImageList_SetIconSize', 3, () => {
    const list = theList();
    if (!list) return 0;
    Object.assign(list, { cx: arg(1), cy: arg(2), pictures: [], images: [] });
    return 1;
  });
  comctl32.register('ImageList_GetImageInfo', 3, () => {
    const list = theList(), out = arg(2);
    if (!list?.pictures[arg(1)] || !out) return 0;
    for (let i = 0; i < SIZEOF_IMAGEINFO; i += 4) memory.writeU32(out + i, 0);
    [0, 0, list.cx, list.cy].forEach((edge, i) => memory.writeU32(out + IMAGE_RECT + i * 4, edge));
    return 1;
  });

  // (instance, name, width, growth, transparent color, type, flags)
  const load = (loader: string) => () => {
    const [instance, name, width, , color, type, flags] = [0, 1, 2, 3, 4, 5, 6].map(arg);
    const handle = emu.callApi(loader, instance, name, type, 0, 0, flags);
    if (!handle) return 0;
    const bitmap = type === IMAGE_BITMAP ? emu.handles.get<BitmapInfo>(handle) : null, icon = emu.handles.get<IconInfo>(handle)?.image;
    const cx = width || bitmap?.height || icon?.width || 0, list = createImageList(emu, cx, bitmap?.height ?? icon?.height ?? cx);
    if (bitmap) addBitmap(emu, imageList(emu, list)!, handle, 0, color);
    else if (icon) put(imageList(emu, list)!, icon);
    return list;
  };
  comctl32.register('ImageList_LoadImage', 7, load('USER32.DLL:LoadImageA'));
  comctl32.register('ImageList_LoadImageA', 7, load('USER32.DLL:LoadImageA'));
  comctl32.register('ImageList_LoadImageW', 7, load('USER32.DLL:LoadImageW'));

  // Dragging pictures and keeping lists in streams are not emulated
  for (const [name, args] of [['BeginDrag', 4], ['DragEnter', 3], ['DragLeave', 1], ['DragMove', 2], ['SetDragCursorImage', 4], ['DragShowNolock', 1]] as const) {
    comctl32.register(`ImageList_${name}`, args, () => 1);
  }
  for (const [name, args] of [['EndDrag', 0], ['GetDragImage', 2], ['Write', 2], ['Read', 1]] as const) comctl32.register(`ImageList_${name}`, args, () => 0);
}
