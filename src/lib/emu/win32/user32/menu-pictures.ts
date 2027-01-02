import type { Emulator } from '../../emulator';
import type { MenuPicture } from '../../../pe/types';
import type { BitmapInfo } from '../gdi32/types';
import { MF_CHECKED, MF_DISABLED, MF_GRAYED, MF_OWNERDRAW, WM_DRAWITEM, WM_MEASUREITEM } from '../types';
import { getMenu, type InternalMenuItem } from './menu-data';
import type { WindowInfo } from './types';

const ODT_MENU = 1, ODA_DRAWENTIRE = 1, ODS_SELECTED = 1, ODS_GRAYED = 2, ODS_DISABLED = 4, ODS_CHECKED = 8;
const SIZEOF_MEASUREITEMSTRUCT = 24, MEASURED_WIDTH = 12, MEASURED_HEIGHT = 16, SIZEOF_DRAWITEMSTRUCT = 48;
/** Space that the system adds to the width of owner-drawn items, for the check mark */
const CHECK_WIDTH = 12;
/** Width of the narrowest menu on the page, without its frame */
const LEAST_WIDTH = 156;
const MENU_COLOR = '#D4D0C8', MAX_DEPTH = 8;

function toUrl(source: CanvasImageSource, width: number, height: number): string | undefined {
  if (typeof document === 'undefined') return undefined;
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  canvas.getContext('2d')?.drawImage(source, 0, 0);
  return canvas.toDataURL?.();
}

const write = (emu: Emulator, at: number, values: number[]) => values.forEach((value, i) => emu.memory.writeU32(at + i * 4, value >>> 0));
const release = (emu: Emulator, at: number) => { emu.callApi('KERNEL32.DLL:HeapFree', 0, 0, at); };

/** Ask the program how large an item is */
function measureItem(emu: Emulator, wnd: WindowInfo, item: InternalMenuItem): { width: number; height: number } {
  if (!item.measured) {
    const about = emu.allocHeap(SIZEOF_MEASUREITEMSTRUCT);
    write(emu, about, [ODT_MENU, 0, item.id, 0, 0, item.itemData].slice(0, SIZEOF_MEASUREITEMSTRUCT / 4));
    emu.callWndProc(wnd.wndProc, wnd.hwnd, WM_MEASUREITEM, 0, about);
    item.measured = { width: emu.memory.readU32(about + MEASURED_WIDTH) + CHECK_WIDTH, height: emu.memory.readU32(about + MEASURED_HEIGHT) };
    release(emu, about);
  }
  return item.measured;
}

/** Let the program draw an item as it is and as it is when selected */
function drawItem(emu: Emulator, wnd: WindowInfo, menu: number, item: InternalMenuItem, width: number): MenuPicture | undefined {
  const { height } = measureItem(emu, wnd, item);
  if (!height || width > emu.screenWidth || height > emu.screenHeight) return undefined;
  const about = emu.allocHeap(SIZEOF_DRAWITEMSTRUCT);
  const hdc = emu.callApi('GDI32.DLL:CreateCompatibleDC', 0) ?? 0;
  const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d')!;
  const bitmap = emu.handles.alloc('bitmap', { width, height, canvas, ctx } satisfies BitmapInfo), before = emu.callApi('GDI32.DLL:SelectObject', hdc, bitmap) ?? 0;
  const state = (item.flags & MF_GRAYED ? ODS_GRAYED : 0) | (item.flags & MF_DISABLED ? ODS_DISABLED : 0) | (item.flags & MF_CHECKED ? ODS_CHECKED : 0);
  const draw = (selected: number) => {
    const dc = emu.getDC(hdc)!;
    dc.ctx.fillStyle = MENU_COLOR;
    dc.ctx.fillRect(0, 0, width, height);
    write(emu, about, [ODT_MENU, 0, item.id, ODA_DRAWENTIRE, state | selected, menu, hdc, 0, 0, width, height, item.itemData]);
    emu.callWndProc(wnd.wndProc, wnd.hwnd, WM_DRAWITEM, 0, about);
    return toUrl(emu.getDC(hdc)!.canvas, width, height);
  };
  const normal = draw(0), selected = draw(ODS_SELECTED);
  emu.callApi('GDI32.DLL:SelectObject', hdc, before);
  emu.callApi('GDI32.DLL:DeleteDC', hdc);
  emu.handles.free(bitmap);
  release(emu, about);
  return normal ? { normal, selected: selected ?? normal, width, height } : undefined;
}

/** Make the pictures of owner-drawn items and of those that are bitmaps, before a menu opens */
export function drawMenuItems(emu: Emulator, hwnd: number, handle: number, deep = false, depth = 0): void {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  const items = getMenu(emu, handle)?.items ?? [];
  const own = wnd?.wndProc && !wnd.win16 ? items.filter(item => item.flags & MF_OWNERDRAW) : [];
  const width = Math.max(LEAST_WIDTH, ...own.map(item => measureItem(emu, wnd!, item).width));
  for (const item of items) {
    if (item.flags & MF_OWNERDRAW) {
      if (wnd?.wndProc && !wnd.win16) item.picture = drawItem(emu, wnd, handle, item, width);
    } else if (item.hBmpItem) {
      const bitmap = emu.handles.getType(item.hBmpItem) === 'bitmap' ? emu.handles.get<BitmapInfo>(item.hBmpItem) : null;
      const url = bitmap ? toUrl(bitmap.canvas, bitmap.width, bitmap.height) : undefined;
      item.picture = url ? { normal: url, selected: url, width: bitmap!.width, height: bitmap!.height, beside: !!item.text } : undefined;
    }
    if (deep && item.hSubMenu && depth < MAX_DEPTH) drawMenuItems(emu, hwnd, item.hSubMenu, deep, depth + 1);
  }
}
