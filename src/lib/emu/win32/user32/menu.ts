import type { Emulator } from '../../emulator';
import { clearMenuBar } from '../../frame-dc';
import { encodeMBCS } from '../../memory';
import {
  MF_BITMAP, MF_BYPOSITION, MF_CHECKED, MF_DEFAULT, MF_DISABLED, MF_GRAYED, MF_HILITE, MF_OWNERDRAW, MF_POPUP, MF_SEPARATOR,
  SC_CLOSE, SC_MAXIMIZE, SC_MINIMIZE, SC_MOVE, SC_RESTORE, SC_SIZE, SC_TASKLIST,
} from '../types';
import { menuBarChanged } from './menu-bar';
import { destroyMenu, findItem, getMenu, loadMenu, menuFromMemory, newMenu, resourceName, type InternalMenuItem } from './menu-data';
import { registerMenuItemInfo } from './menu-item-info';
import { registerTrackPopupMenu } from './track-popup-menu';
import type { WindowInfo } from './types';

const NONE = 0xFFFFFFFF;

const SYSTEM_COMMANDS: [number, string][] = [
  [SC_RESTORE, '&Restore'], [SC_MOVE, '&Move'], [SC_SIZE, '&Size'], [SC_MINIMIZE, 'Mi&nimize'], [SC_MAXIMIZE, 'Ma&ximize'], [0, ''], [SC_CLOSE, '&Close\tAlt+F4'],
];

// Flags of ChangeMenu, the call of Windows 2 that the others replaced
const MF_CHANGE = 0x80, MF_APPEND = 0x100, MF_DELETE = 0x200, MF_REMOVE = 0x1000;

export function registerMenu(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL'), { memory } = emu;
  const changed = () => emu.onMenuChanged?.();
  registerMenuItemInfo(emu, changed);
  registerTrackPopupMenu(emu);

  user32.register('CreateMenu', 0, () => newMenu(emu));
  user32.register('CreatePopupMenu', 0, () => newMenu(emu));
  user32.register('DestroyMenu', 1, () => {
    const menu = emu.readArg(0);
    if (!getMenu(emu, menu)) return 0;
    destroyMenu(emu, menu);
    return 1;
  });
  user32.register('LoadMenuA', 2, () => loadMenu(emu, emu.readArg(0), resourceName(emu, emu.readArg(1), false)));
  user32.register('LoadMenuW', 2, () => loadMenu(emu, emu.readArg(0), resourceName(emu, emu.readArg(1), true)));
  user32.register('LoadMenuIndirectA', 1, () => menuFromMemory(emu, emu.readArg(0)));
  user32.register('LoadMenuIndirectW', 1, () => menuFromMemory(emu, emu.readArg(0)));
  user32.register('IsMenu', 1, () => getMenu(emu, emu.readArg(0)) ? 1 : 0);

  user32.register('SetMenu', 2, () => { // (window, menu)
    const hwnd = emu.readArg(0), wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!wnd) return 0;
    const had = wnd.hMenu !== 0;
    wnd.hMenu = emu.readArg(1);
    clearMenuBar(emu, hwnd);
    changed();
    return had === (wnd.hMenu !== 0) ? 1 : menuBarChanged(emu, wnd);
  });
  user32.register('GetMenu', 1, () => emu.handles.get<WindowInfo>(emu.readArg(0))?.hMenu || 0);
  user32.register('DrawMenuBar', 1, () => {
    clearMenuBar(emu, emu.readArg(0));
    changed();
    return 1;
  });

  const systemMenus = new Map<number, number>();
  user32.register('GetSystemMenu', 2, () => { // (window, revert)
    const hwnd = emu.readArg(0);
    if (emu.readArg(1)) { systemMenus.delete(hwnd); return 0; }
    const known = systemMenus.get(hwnd);
    if (known && getMenu(emu, known)) return known;
    const menu = newMenu(emu, SYSTEM_COMMANDS.map(([id, text]) => ({ id, text, flags: text ? 0 : MF_SEPARATOR, hSubMenu: 0, itemData: 0, hBmpItem: 0 })));
    systemMenus.set(hwnd, menu);
    return menu;
  });

  // --- Changing items ---

  /** An item from the arguments (…, flags, command or menu, text or data) */
  const describe = (flags: number, id: number, content: number, wide: boolean): InternalMenuItem => {
    const isText = !(flags & (MF_SEPARATOR | MF_BITMAP | MF_OWNERDRAW)) && content;
    return {
      id, flags: flags & ~MF_BYPOSITION, hSubMenu: flags & MF_POPUP ? id : 0,
      text: !isText ? '' : wide ? memory.readUTF16String(content) : memory.readCString(content),
      itemData: flags & MF_OWNERDRAW ? content : 0, hBmpItem: flags & MF_BITMAP && !(flags & MF_OWNERDRAW) ? content : 0,
    };
  };
  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    user32.register(`AppendMenu${suffix}`, 4, () => { // (menu, flags, id, content)
      const menu = getMenu(emu, emu.readArg(0));
      if (!menu) return 0;
      menu.items.push(describe(emu.readArg(1), emu.readArg(2), emu.readArg(3), wide));
      changed();
      return 1;
    });
    user32.register(`InsertMenu${suffix}`, 5, () => { // (menu, item, flags, id, content)
      const menu = getMenu(emu, emu.readArg(0)), flags = emu.readArg(2);
      if (!menu) return 0;
      const place = findItem(emu, emu.readArg(0), emu.readArg(1), flags), item = describe(flags, emu.readArg(3), emu.readArg(4), wide);
      if (place) place.menu.items.splice(place.index, 0, item); else menu.items.push(item);
      changed();
      return 1;
    });
    user32.register(`ModifyMenu${suffix}`, 5, () => { // (menu, item, flags, id, content)
      const which = emu.readArg(1), flags = emu.readArg(2), found = findItem(emu, emu.readArg(0), which, flags);
      // System menus no longer have the item for the task list, but replacing it still succeeds
      if (!found) return getMenu(emu, emu.readArg(0)) && which === SC_TASKLIST && !(flags & MF_BYPOSITION) ? 1 : 0;
      const { hSubMenu } = found.item;
      Object.assign(found.item, describe(flags, emu.readArg(3), emu.readArg(4), wide));
      if (hSubMenu && hSubMenu !== found.item.hSubMenu) destroyMenu(emu, hSubMenu);
      changed();
      return 1;
    });
    user32.register(`GetMenuString${suffix}`, 5, () => { // (menu, item, buffer, size, flags)
      const text = findItem(emu, emu.readArg(0), emu.readArg(1), emu.readArg(4))?.item.text, buffer = emu.readArg(2), size = emu.readArg(3);
      if (text === undefined) return 0;
      const bytes = wide ? null : encodeMBCS(text), length = bytes?.length ?? text.length;
      if (!buffer || !size) return length;
      const count = Math.min(length, size - 1);
      if (bytes) {
        memory.copyFrom(buffer, bytes.subarray(0, count));
        memory.writeU8(buffer + count, 0);
      } else memory.writeUTF16String(buffer, text.slice(0, count));
      return count;
    });
  }

  user32.register('ChangeMenuA', 5, () => { // (menu, item, content, id, flags)
    const menu = getMenu(emu, emu.readArg(0)), all = emu.readArg(4);
    const found = findItem(emu, emu.readArg(0), emu.readArg(1), all);
    if (!menu || (!(all & MF_APPEND) && !found)) return 0;
    if (all & (MF_DELETE | MF_REMOVE)) found!.menu.items.splice(found!.index, 1);
    else {
      const item = describe(all & ~(MF_APPEND | MF_CHANGE), emu.readArg(3), emu.readArg(2), false);
      if (all & MF_APPEND) menu.items.push(item); else found!.menu.items.splice(found!.index, all & MF_CHANGE ? 1 : 0, item);
    }
    changed();
    return 1;
  });

  const take = (destroy: boolean) => () => { // (menu, item, flags)
    const found = findItem(emu, emu.readArg(0), emu.readArg(1), emu.readArg(2));
    if (!found) return 0;
    found.menu.items.splice(found.index, 1);
    if (destroy && found.item.hSubMenu) destroyMenu(emu, found.item.hSubMenu);
    changed();
    return 1;
  };
  user32.register('DeleteMenu', 3, take(true));
  user32.register('RemoveMenu', 3, take(false));

  const change = (mask: number) => () => { // (menu, item, flags); returns the flags the item had
    const flags = emu.readArg(2), item = findItem(emu, emu.readArg(0), emu.readArg(1), flags)?.item;
    if (!item) return NONE;
    const before = item.flags & mask;
    item.flags = (item.flags & ~mask) | (flags & mask);
    if (item.flags !== (item.flags & ~mask | before)) changed();
    return before;
  };
  user32.register('CheckMenuItem', 3, change(MF_CHECKED));
  user32.register('EnableMenuItem', 3, change(MF_GRAYED | MF_DISABLED));
  user32.register('HiliteMenuItem', 4, () => {
    const flags = emu.readArg(3), item = findItem(emu, emu.readArg(1), emu.readArg(2), flags)?.item;
    if (item) item.flags = (item.flags & ~MF_HILITE) | (flags & MF_HILITE);
    return item ? 1 : 0;
  });
  user32.register('CheckMenuRadioItem', 5, () => { // (menu, first, last, checked, flags)
    const checked = emu.readArg(3), flags = emu.readArg(4);
    for (let which = emu.readArg(1); which <= emu.readArg(2); which++) {
      const item = findItem(emu, emu.readArg(0), which, flags)?.item;
      if (item) item.flags = which === checked ? item.flags | MF_CHECKED : item.flags & ~MF_CHECKED;
    }
    changed();
    return 1;
  });
  user32.register('SetMenuDefaultItem', 3, () => { // (menu, item, by position)
    const menu = getMenu(emu, emu.readArg(0)), item = findItem(emu, emu.readArg(0), emu.readArg(1), emu.readArg(2) ? MF_BYPOSITION : 0)?.item;
    if (!menu) return 0;
    for (const other of menu.items) other.flags &= ~MF_DEFAULT;
    if (item) item.flags |= MF_DEFAULT;
    changed();
    return 1;
  });
  user32.register('SetMenuItemBitmaps', 5, () => 1);

  // --- Questions ---

  user32.register('GetMenuItemCount', 1, () => getMenu(emu, emu.readArg(0))?.items.length ?? NONE);
  user32.register('GetMenuItemID', 2, () => {
    const item = getMenu(emu, emu.readArg(0))?.items[emu.readArg(1)];
    return item && !item.hSubMenu ? item.id : NONE;
  });
  user32.register('GetSubMenu', 2, () => getMenu(emu, emu.readArg(0))?.items[emu.readArg(1)]?.hSubMenu ?? 0);
  user32.register('GetMenuState', 3, () => {
    const item = findItem(emu, emu.readArg(0), emu.readArg(1), emu.readArg(2))?.item;
    if (!item) return NONE;
    // Of an item that opens a menu the high byte is the number of items in it
    return item.hSubMenu ? (item.flags & 0xFF) | MF_POPUP | ((getMenu(emu, item.hSubMenu)?.items.length ?? 0) & 0xFF) << 8 : item.flags & 0xFFFF;
  });
  user32.register('GetMenuDefaultItem', 3, () => {
    const items = getMenu(emu, emu.readArg(0))?.items ?? [], index = items.findIndex(item => item.flags & MF_DEFAULT);
    return index < 0 ? NONE : emu.readArg(1) ? index : items[index].id;
  });
  user32.register('GetMenuItemRect', 4, () => { // (window, menu, item, rectangle)
    [0, 0, 100, 20].forEach((edge, i) => { if (emu.readArg(3)) memory.writeU32(emu.readArg(3) + i * 4, edge); });
    return 1;
  });
  user32.register('GetMenuCheckMarkDimensions', 0, () => (13 << 16) | 13);
  user32.register('MenuItemFromPoint', 4, () => NONE);
  user32.register('EndMenu', 0, () => 1);
}
