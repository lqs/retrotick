import type { Emulator } from '../../emulator';
import { encodeMBCS } from '../../memory';
import {
  MFS_CHECKED, MFS_DEFAULT, MFS_GRAYED, MFT_BITMAP, MFT_OWNERDRAW, MFT_SEPARATOR, MF_BYPOSITION, MF_CHECKED, MF_DEFAULT, MF_DISABLED, MF_GRAYED, MF_POPUP,
  MIIM_BITMAP, MIIM_DATA, MIIM_FTYPE, MIIM_ID, MIIM_STATE, MIIM_STRING, MIIM_SUBMENU, MIIM_TYPE,
} from '../types';
import { findItem, getMenu, type InternalMenuItem } from './menu-data';

// MENUITEMINFO
const MII_MASK = 4, MII_TYPE = 8, MII_STATE = 12, MII_ID = 16, MII_SUBMENU = 20, MII_CHECKED = 24, MII_UNCHECKED = 28, MII_DATA = 32, MII_TEXT = 36, MII_CCH = 40, MII_BITMAP = 44;
const TYPE_FLAGS = MFT_BITMAP | MFT_OWNERDRAW | MFT_SEPARATOR; // the same bits as MF_*

export function registerMenuItemInfo(emu: Emulator, changed: () => void): void {
  const user32 = emu.registerDll('USER32.DLL'), { memory } = emu;

  const apply = (at: number, item: InternalMenuItem, wide: boolean) => {
    const mask = memory.readU32(at + MII_MASK), type = memory.readU32(at + MII_TYPE), text = memory.readU32(at + MII_TEXT);
    if (mask & (MIIM_TYPE | MIIM_FTYPE)) item.flags = (item.flags & ~TYPE_FLAGS) | (type & TYPE_FLAGS);
    if (mask & MIIM_STRING || (mask & MIIM_TYPE && !(type & TYPE_FLAGS))) item.text = !text ? '' : wide ? memory.readUTF16String(text) : memory.readCString(text);
    if (mask & MIIM_STATE) {
      const state = memory.readU32(at + MII_STATE);
      item.flags = (item.flags & ~(MF_GRAYED | MF_DISABLED | MF_CHECKED | MF_DEFAULT))
        | (state & MFS_GRAYED ? MF_GRAYED : 0) | (state & MFS_CHECKED ? MF_CHECKED : 0) | (state & MFS_DEFAULT ? MF_DEFAULT : 0);
    }
    if (mask & MIIM_ID) item.id = memory.readU32(at + MII_ID);
    if (mask & MIIM_SUBMENU) {
      item.hSubMenu = memory.readU32(at + MII_SUBMENU);
      item.flags = item.hSubMenu ? item.flags | MF_POPUP : item.flags & ~MF_POPUP;
    }
    if (mask & MIIM_DATA) item.itemData = memory.readU32(at + MII_DATA);
    if (mask & MIIM_BITMAP) item.hBmpItem = memory.readU32(at + MII_BITMAP);
  };

  const report = (at: number, item: InternalMenuItem, wide: boolean) => {
    const mask = memory.readU32(at + MII_MASK), type = item.flags & TYPE_FLAGS;
    if (mask & (MIIM_TYPE | MIIM_FTYPE)) memory.writeU32(at + MII_TYPE, type);
    if (mask & MIIM_STATE) {
      memory.writeU32(at + MII_STATE, (item.flags & (MF_GRAYED | MF_DISABLED) ? MFS_GRAYED : 0)
        | (item.flags & MF_CHECKED ? MFS_CHECKED : 0) | (item.flags & MF_DEFAULT ? MFS_DEFAULT : 0));
    }
    if (mask & MIIM_ID) memory.writeU32(at + MII_ID, item.id);
    if (mask & MIIM_SUBMENU) memory.writeU32(at + MII_SUBMENU, item.hSubMenu);
    if (mask & MIIM_DATA) memory.writeU32(at + MII_DATA, item.itemData);
    if (mask & MIIM_BITMAP) memory.writeU32(at + MII_BITMAP, item.hBmpItem);
    memory.writeU32(at + MII_CHECKED, 0);
    memory.writeU32(at + MII_UNCHECKED, 0);
    if (!(mask & MIIM_STRING) && (!(mask & MIIM_TYPE) || type)) return;
    const buffer = memory.readU32(at + MII_TEXT), room = memory.readU32(at + MII_CCH);
    const bytes = wide ? null : encodeMBCS(item.text), length = bytes?.length ?? item.text.length;
    if (!buffer || !room) { memory.writeU32(at + MII_CCH, length); return; }
    const count = Math.min(length, room - 1);
    if (bytes) {
      memory.copyFrom(buffer, bytes.subarray(0, count));
      memory.writeU8(buffer + count, 0);
    } else memory.writeUTF16String(buffer, item.text.slice(0, count));
    memory.writeU32(at + MII_CCH, count);
  };

  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    user32.register(`InsertMenuItem${suffix}`, 4, () => { // (menu, item, by position, info)
      const menu = getMenu(emu, emu.readArg(0)), which = emu.readArg(1), byPosition = emu.readArg(2) ? MF_BYPOSITION : 0;
      if (!menu || !emu.readArg(3)) return 0;
      const item: InternalMenuItem = { id: 0, text: '', flags: 0, hSubMenu: 0, itemData: 0, hBmpItem: 0 };
      apply(emu.readArg(3), item, wide);
      const place = findItem(emu, emu.readArg(0), which, byPosition);
      if (place) place.menu.items.splice(place.index, 0, item); else menu.items.push(item);
      changed();
      return 1;
    });
    user32.register(`SetMenuItemInfo${suffix}`, 4, () => {
      const found = findItem(emu, emu.readArg(0), emu.readArg(1), emu.readArg(2) ? MF_BYPOSITION : 0);
      if (!found || !emu.readArg(3)) return 0;
      apply(emu.readArg(3), found.item, wide);
      changed();
      return 1;
    });
    user32.register(`GetMenuItemInfo${suffix}`, 4, () => {
      const found = findItem(emu, emu.readArg(0), emu.readArg(1), emu.readArg(2) ? MF_BYPOSITION : 0);
      if (!found || !emu.readArg(3)) return 0;
      report(emu.readArg(3), found.item, wide);
      return 1;
    });
  }
}
