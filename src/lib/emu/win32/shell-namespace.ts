import type { Emulator } from '../emulator';
import { decodeMBCS, encodeMBCS } from '../memory';
import { ComClass } from './com-class';
import { unknownMethods, type Counted } from './ole/com-helpers';
import { registerFileInfo } from './shell-file-info';
import { E_FAIL, E_INVALIDARG, E_NOTIMPL, S_FALSE, S_OK } from './ole/constants';

const CSIDL_FOLDER_MASK = 0xFF, CSIDL_DRIVES = 0x11;
/** By CSIDL; the user's own files are on D: */
export const SPECIAL_FOLDERS: Record<number, string> = {
  0x00: 'D:\\', 0x05: 'D:\\', 0x10: 'D:\\', 0x1A: 'D:\\', 0x1C: 'D:\\', 0x23: 'D:\\', // desktop, documents, application data
  0x14: 'C:\\WINDOWS\\FONTS', 0x24: 'C:\\WINDOWS', 0x25: 'C:\\WINDOWS\\SYSTEM32',
  // Start menu: programs, start-up, all of it; the same for all users
  0x02: 'C:\\WINDOWS\\START MENU\\PROGRAMS', 0x07: 'C:\\WINDOWS\\START MENU\\PROGRAMS\\STARTUP', 0x0B: 'C:\\WINDOWS\\START MENU',
  0x17: 'C:\\WINDOWS\\START MENU\\PROGRAMS', 0x18: 'C:\\WINDOWS\\START MENU\\PROGRAMS\\STARTUP', 0x16: 'C:\\WINDOWS\\START MENU',
  0x19: 'D:\\', 0x2E: 'D:\\', // desktop and documents of all users
  0x06: 'C:\\WINDOWS\\FAVORITES', 0x08: 'C:\\WINDOWS\\RECENT', 0x09: 'C:\\WINDOWS\\SENDTO', 0x15: 'C:\\WINDOWS\\SHELLNEW',
  // Pictures, music and films, of the user and of all users
  0x27: 'D:\\', 0x0D: 'D:\\', 0x0E: 'D:\\', 0x36: 'D:\\', 0x35: 'D:\\', 0x37: 'D:\\',
  0x28: 'D:\\', 0x29: 'C:\\WINDOWS\\SYSTEM32', 0x2A: 'C:\\PROGRAM FILES', 0x2C: 'C:\\PROGRAM FILES\\COMMON FILES', // profile, 32-bit system folders
  0x1B: 'C:\\WINDOWS\\PRINTHOOD', 0x13: 'C:\\WINDOWS\\NETHOOD', 0x1F: 'C:\\WINDOWS\\FAVORITES', 0x20: 'C:\\WINDOWS\\TEMPORARY INTERNET FILES',
  0x21: 'C:\\WINDOWS\\COOKIES', 0x22: 'C:\\WINDOWS\\HISTORY', 0x2D: 'C:\\WINDOWS\\TEMPLATES',
  0x26: 'C:\\PROGRAM FILES', 0x2B: 'C:\\PROGRAM FILES\\COMMON FILES',
};
export const specialFolderPath = (csidl: number): string | undefined => SPECIAL_FOLDERS[csidl & CSIDL_FOLDER_MASK];

const IID_ISHELLFOLDER = '000214e6-0000-0000-c000-000000000046', IID_IENUMIDLIST = '000214f2-0000-0000-c000-000000000046';
const HRESULT_FILE_NOT_FOUND = 0x80070002;
const SHCONTF_FOLDERS = 0x20, SHCONTF_NONFOLDERS = 0x40, SHGDN_FORPARSING = 0x8000;
const STRRET_CSTR = 2, STRRET_TEXT = 4;
const SFGAO_CANCOPY = 1, SFGAO_CANLINK = 4, SFGAO_HASPROPSHEET = 0x40, SFGAO_FILESYSANCESTOR = 0x10000000;
const SFGAO_FOLDER = 0x20000000, SFGAO_FILESYSTEM = 0x40000000, SFGAO_HASSUBFOLDER = 0x80000000;
const DRIVES = ['C:', 'D:'];
/** Item that stands for the list of drives; no file can have this name */
const MY_COMPUTER = '::';

interface Folder extends Counted { items: string[] }
interface ItemEnumerator extends Counted { items: string[]; position: number }

/**
 * The folders as the shell shows them. An item list holds one text per item: drives and
 * the names of files, below "My Computer" on the desktop, which is the empty list.
 */
export function registerShellNamespace(emu: Emulator): void {
  const shell32 = emu.registerDll('SHELL32.DLL'), { memory } = emu;

  const readList = (list: number): string[] => {
    const items: string[] = [];
    for (let at = list; at && memory.readU16(at); at += memory.readU16(at)) items.push(decodeMBCS(memory.slice(at + 2, memory.readU16(at) - 3)));
    return items;
  };
  const makeList = (items: string[]): number => {
    const bytes = items.flatMap(item => { const text = encodeMBCS(item), size = text.length + 3; return [size & 0xFF, size >> 8, ...text, 0]; });
    const list = emu.allocHeap(bytes.length + 2);
    memory.copyFrom(list, Uint8Array.of(...bytes, 0, 0));
    return list;
  };
  const listOfPath = (path: string) => [MY_COMPUTER, ...path.split('\\').filter(part => part)];
  const isComputer = (items: string[]) => items.length === 1 && items[0] === MY_COMPUTER;
  const pathOfList = (items: string[]): string => {
    if (!items.length) return SPECIAL_FOLDERS[0];
    const parts = items[0] === MY_COMPUTER ? items.slice(1) : [SPECIAL_FOLDERS[0].slice(0, 2), ...items];
    return parts.length === 1 ? parts[0] + '\\' : parts.join('\\');
  };
  const isFolder = (items: string[]) => {
    const path = pathOfList(items);
    return path.length <= 3 || emu.fs.getVirtualDirListing(path, emu.additionalFiles).some(entry => entry.isDir);
  };

  const nameOfList = (items: string[]): string => {
    const name = items[items.length - 1] ?? '';
    return !name ? 'Desktop' : name === MY_COMPUTER ? 'My Computer' : DRIVES.includes(name) ? `(${name})` : name;
  };
  registerFileInfo(emu, { read: readList, path: pathOfList, name: nameOfList, isComputer, isFolder, fromPath: listOfPath });

  const enumerators: ComClass<ItemEnumerator> = new ComClass<ItemEnumerator>(emu, 'IEnumIDList', [3, 1, 1, 4, 2, 1, 2], get => ({
    ...unknownMethods(emu, [IID_IENUMIDLIST], get, (_, address) => enumerators.delete(address)),
    3: () => { // Next(count, results, fetched)
      const list = get(), count = emu.readArg(1), items = list.items.slice(list.position, list.position + count);
      items.forEach((item, i) => memory.writeU32(emu.readArg(2) + i * 4, makeList([item])));
      list.position += items.length;
      if (emu.readArg(3)) memory.writeU32(emu.readArg(3), items.length);
      return items.length === count ? S_OK : S_FALSE;
    },
    4: () => { get().position += emu.readArg(1); return S_OK; },
    5: () => { get().position = 0; return S_OK; },
    6: () => { memory.writeU32(emu.readArg(1), enumerators.create({ ...get(), references: 1 })); return S_OK; },
  }));

  const contents = ({ items }: Folder, flags: number): string[] => {
    if (isComputer(items)) return flags & SHCONTF_FOLDERS ? DRIVES : [];
    const found = emu.fs.getVirtualDirListing(pathOfList(items).replace(/\\?$/, '\\*'), emu.additionalFiles)
      .filter(({ name, isDir }) => name !== '.' && name !== '..' && flags & (isDir ? SHCONTF_FOLDERS : SHCONTF_NONFOLDERS)).map(({ name }) => name);
    return !items.length && flags & SHCONTF_FOLDERS ? [MY_COMPUTER, ...found] : found;
  };

  const folders: ComClass<Folder> = new ComClass<Folder>(emu, 'IShellFolder', [3, 1, 1, 7, 4, 5, 5, 4, 4, 4, 7, 4, 6], get => ({
    ...unknownMethods(emu, [IID_ISHELLFOLDER], get, (_, address) => folders.delete(address)),
    3: () => { // ParseDisplayName(hwnd, context, name, eaten, list, attributes)
      const name = memory.readUTF16String(emu.readArg(3)), absolute = /^[A-Z]:/i.test(name);
      const path = absolute ? name : `${pathOfList(get().items).replace(/\\$/, '')}\\${name}`;
      const exists = /^[A-Z]:\\?$/i.test(path) || emu.fs.getVirtualDirListing(path.replace(/\\$/, ''), emu.additionalFiles).length > 0;
      if (emu.readArg(4)) memory.writeU32(emu.readArg(4), exists ? name.length : 0);
      memory.writeU32(emu.readArg(5), exists ? makeList(absolute && !get().items.length ? listOfPath(path) : name.split('\\').filter(part => part)) : 0);
      return exists ? S_OK : HRESULT_FILE_NOT_FOUND;
    },
    4: () => { // EnumObjects(hwnd, flags, result)
      memory.writeU32(emu.readArg(3), enumerators.create({ items: contents(get(), emu.readArg(2)), position: 0, references: 1 }));
      return S_OK;
    },
    5: () => { // BindToObject(list, context, interface, result)
      const items = [...get().items, ...readList(emu.readArg(1))], folder = isFolder(items);
      memory.writeU32(emu.readArg(4), folder ? folders.create({ items, references: 1 }) : 0);
      return folder ? S_OK : E_FAIL;
    },
    6: () => { memory.writeU32(emu.readArg(4), 0); return E_NOTIMPL; },
    7: () => { // CompareIDs(column, first, second): folders before files, then by name
      const [first, second] = [2, 3].map(i => readList(emu.readArg(i)).join('\\'));
      const order = Number(second.startsWith(MY_COMPUTER)) - Number(first.startsWith(MY_COMPUTER)) || first.localeCompare(second);
      return Math.sign(order) & 0xFFFF;
    },
    8: () => { memory.writeU32(emu.readArg(3), 0); return E_NOTIMPL; },
    9: () => { // GetAttributesOf(count, lists, attributes)
      const at = emu.readArg(3);
      let all = memory.readU32(at);
      for (let i = 0; i < emu.readArg(1); i++) {
        const items = [...get().items, ...readList(memory.readU32(emu.readArg(2) + i * 4))], top = isComputer(items);
        const folder = isFolder(items) ? SFGAO_FOLDER | SFGAO_FILESYSANCESTOR | SFGAO_HASSUBFOLDER : 0;
        all &= SFGAO_CANLINK | SFGAO_HASPROPSHEET | folder | (top ? 0 : SFGAO_CANCOPY | SFGAO_FILESYSTEM);
      }
      memory.writeU32(at, all >>> 0);
      return S_OK;
    },
    10: () => { memory.writeU32(emu.readArg(6), 0); return E_NOTIMPL; },
    11: () => { // GetDisplayNameOf(list, flags, name)
      const items = readList(emu.readArg(1)), at = emu.readArg(3);
      memory.writeU32(at, STRRET_CSTR);
      memory.writeCString(at + STRRET_TEXT, emu.readArg(2) & SHGDN_FORPARSING ? pathOfList([...get().items, ...items]) : nameOfList([...get().items, ...items]));
      return S_OK;
    },
    12: () => E_NOTIMPL, // SetNameOf
  }));
  let desktop = 0;
  shell32.register('SHGetDesktopFolder', 1, () => {
    desktop ||= folders.create({ items: [], references: 1 });
    folders.get(desktop)!.references++;
    memory.writeU32(emu.readArg(0), desktop);
    return S_OK;
  });

  shell32.register('SHGetSpecialFolderLocation', 3, () => { // (hwnd, csidl, result)
    const csidl = emu.readArg(1) & CSIDL_FOLDER_MASK, path = specialFolderPath(csidl);
    memory.writeU32(emu.readArg(2), 0);
    if (!path && csidl !== CSIDL_DRIVES) return E_INVALIDARG;
    memory.writeU32(emu.readArg(2), makeList(!csidl ? [] : path ? listOfPath(path) : [MY_COMPUTER]));
    return S_OK;
  });
  const pathFromList = (wide: boolean) => () => {
    const items = readList(emu.readArg(0));
    if (!emu.readArg(0) || (items.length === 1 && items[0] === MY_COMPUTER)) return 0;
    if (wide) memory.writeUTF16String(emu.readArg(1), pathOfList(items)); else memory.writeCString(emu.readArg(1), pathOfList(items));
    return 1;
  };
  shell32.register('SHGetPathFromIDList', 2, pathFromList(false));
  shell32.register('SHGetPathFromIDListA', 2, pathFromList(false));
  shell32.register('SHGetPathFromIDListW', 2, pathFromList(true));
}
