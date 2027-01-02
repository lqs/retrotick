import type { Emulator } from '../../emulator';
import { parseMenuTemplate } from '../../../pe/extract-menu';
import type { MenuItem, MenuPicture } from '../../../pe/types';
import { findResourceForModule } from '../kernel32/resource';
import { MF_BYPOSITION, MF_CHECKED, MF_DEFAULT, MF_DISABLED, MF_GRAYED, MF_OWNERDRAW, MF_POPUP, MF_SEPARATOR } from '../types';

const RT_MENU = 4;

export interface InternalMenuItem {
  /** Command that the item sends */
  id: number;
  text: string;
  /** MF_* */
  flags: number;
  /** Handle of the menu it opens, or 0 */
  hSubMenu: number;
  itemData: number;
  hBmpItem: number;
  /** Size of an owner-drawn item */
  measured?: { width: number; height: number };
  picture?: MenuPicture;
}

export interface MenuData { items: InternalMenuItem[] }

export const getMenu = (emu: Emulator, menu: number): MenuData | null =>
  emu.handles.getType(menu) === 'menu' ? emu.handles.get<MenuData>(menu) : null;

export const newMenu = (emu: Emulator, items: InternalMenuItem[] = []): number => emu.handles.alloc('menu', { items } satisfies MenuData);

export function destroyMenu(emu: Emulator, handle: number): void {
  const menu = getMenu(emu, handle);
  if (!menu) return;
  emu.handles.free(handle);
  for (const item of menu.items) if (item.hSubMenu) destroyMenu(emu, item.hSubMenu);
}

/** An item by position, or by command: then the menus it opens are searched as well */
export function findItem(emu: Emulator, handle: number, which: number, flags: number): { menu: MenuData; index: number; item: InternalMenuItem } | null {
  const menu = getMenu(emu, handle);
  if (!menu) return null;
  if (flags & MF_BYPOSITION) return which < menu.items.length ? { menu, index: which, item: menu.items[which] } : null;
  const index = menu.items.findIndex(item => item.id === which && !item.hSubMenu);
  if (index >= 0) return { menu, index, item: menu.items[index] };
  for (const item of menu.items) {
    const found = item.hSubMenu && item.hSubMenu !== handle ? findItem(emu, item.hSubMenu, which, flags) : null;
    if (found) return found;
  }
  return null;
}

export function menuFromTemplate(emu: Emulator, items: MenuItem[]): number {
  return newMenu(emu, items.map(item => {
    const hSubMenu = item.children ? menuFromTemplate(emu, item.children) : 0;
    const flags = (item.isSeparator ? MF_SEPARATOR : 0) | (item.isGrayed ? MF_GRAYED : 0) | (item.isChecked ? MF_CHECKED : 0)
      | (item.isDefault ? MF_DEFAULT : 0) | (hSubMenu ? MF_POPUP : 0);
    return { id: hSubMenu || item.id, text: item.text, flags, hSubMenu, itemData: 0, hBmpItem: 0 };
  }));
}

/** Largest template read from memory, where its size is not known */
const MAX_TEMPLATE = 0x10000;

export function menuFromMemory(emu: Emulator, address: number, size = MAX_TEMPLATE): number {
  const bytes = emu.memory.slice(address, size).slice();
  return menuFromTemplate(emu, parseMenuTemplate(bytes.buffer, 0, bytes.length).items);
}

/** Load a menu from the resources of a module; 0 when there is none with that name */
export function loadMenu(emu: Emulator, instance: number, name: number | string): number {
  const number = typeof name === 'string' && /^#\d+$/.test(name) ? Number(name.slice(1)) : name;
  const entry = findResourceForModule(emu, instance, RT_MENU, number);
  return entry ? menuFromMemory(emu, entry.imageBase + entry.dataRva, entry.dataSize) : 0;
}

/** Name of a resource given as a pointer or a number */
export const resourceName = (emu: Emulator, name: number, wide: boolean): number | string =>
  name < 0x10000 ? name : wide ? emu.memory.readUTF16String(name) : emu.memory.readCString(name);

/** What the UI shows of a menu */
export function menuItems(emu: Emulator, handle: number, depth = 0): MenuItem[] {
  const MAX_DEPTH = 16; // a menu may contain itself
  return (depth < MAX_DEPTH ? getMenu(emu, handle)?.items ?? [] : []).map(item => ({
    id: item.id, text: item.text,
    isSeparator: !!(item.flags & MF_SEPARATOR) || (!item.text && !(item.flags & (MF_OWNERDRAW | MF_POPUP)) && !item.id && !item.hBmpItem),
    isChecked: !!(item.flags & MF_CHECKED), isGrayed: !!(item.flags & (MF_GRAYED | MF_DISABLED)), isDefault: !!(item.flags & MF_DEFAULT),
    children: item.hSubMenu ? menuItems(emu, item.hSubMenu, depth + 1) : null, handle: item.hSubMenu, picture: item.picture,
  }));
}
