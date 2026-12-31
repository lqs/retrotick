import type { Emulator } from '../emulator';
import { ComClass } from './com-class';
import { allocWideString, readGuid, unknownMethods, type Counted } from './ole/com-helpers';
import { E_FAIL, E_INVALIDARG, E_NOTIMPL, S_FALSE, S_OK } from './ole/constants';

const IID_ISHELLITEM = '43826d1e-e718-42ee-bc55-a1e261c37bfe', IID_ISHELLITEMARRAY = 'b63ea76d-1f85-456f-a19c-48159efa858b';
/** Forms of the name that are not a path: the last part alone */
const SIGDN_NORMALDISPLAY = 0, SIGDN_PARENTRELATIVEPARSING = 0x80018001, SIGDN_PARENTRELATIVEEDITING = 0x80031001;
const SIGDN_PARENTRELATIVEFORADDRESSBAR = 0x8007C001, SIGDN_PARENTRELATIVE = 0x80080001, SIGDN_URL = 0x80068000;
const LAST_PART = new Set([SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING, SIGDN_PARENTRELATIVEEDITING, SIGDN_PARENTRELATIVEFORADDRESSBAR, SIGDN_PARENTRELATIVE]);
const SFGAO_FILESYSTEM = 0x40000000, SFGAO_FOLDER = 0x20000000;

interface ShellItem extends Counted { path: string }
interface ShellItemArray extends Counted { paths: string[] }

const fileName = (path: string): string => path.replace(/\\$/, '').replace(/^.*\\/, '') || path;

/** IShellItem and IShellItemArray for files and folders */
export class ShellItems {
  private readonly items: ComClass<ShellItem>;
  private readonly arrays: ComClass<ShellItemArray>;

  constructor(private readonly emu: Emulator) {
    const { memory } = emu, arg = (i: number) => emu.readArg(i);
    this.items = new ComClass(emu, 'IShellItem', [3, 1, 1, 5, 2, 3, 3, 4], get => ({
      ...unknownMethods(emu, [IID_ISHELLITEM], get, (_, address) => this.items.delete(address)),
      3: () => E_NOTIMPL, // BindToHandler
      4: () => { // GetParent
        const { path } = get(), parent = path.replace(/\\$/, '').replace(/[^\\]*$/, '');
        memory.writeU32(arg(1), parent ? this.create(parent) : 0);
        return parent ? S_OK : E_FAIL;
      },
      5: () => { // GetDisplayName(form, name)
        const { path } = get(), form = arg(1);
        if (!arg(2)) return E_INVALIDARG;
        const name = LAST_PART.has(form) ? fileName(path) : form === SIGDN_URL ? encodeURI(`file:///${path.replace(/\\/g, '/')}`) : path;
        memory.writeU32(arg(2), allocWideString(emu, name));
        return S_OK;
      },
      6: () => { // GetAttributes(mask, attributes)
        const attributes = (SFGAO_FILESYSTEM | (/\\$/.test(get().path) ? SFGAO_FOLDER : 0)) & arg(1);
        memory.writeU32(arg(2), attributes);
        return attributes === (arg(1) | 0) ? S_OK : S_FALSE;
      },
      7: () => { // Compare(item, how, order)
        const other = this.pathOf(arg(1)), order = other === undefined ? 1 : get().path.localeCompare(other, undefined, { sensitivity: 'accent' });
        if (arg(3)) memory.writeU32(arg(3), order >>> 0);
        return order ? S_FALSE : S_OK;
      },
    }));
    this.arrays = new ComClass(emu, 'IShellItemArray', [3, 1, 1, 5, 4, 4, 4, 2, 3, 2], get => ({
      ...unknownMethods(emu, [IID_ISHELLITEMARRAY], get, (_, address) => this.arrays.delete(address)),
      3: () => E_NOTIMPL, 4: () => E_NOTIMPL, 5: () => E_NOTIMPL, 6: () => E_NOTIMPL, 9: () => E_NOTIMPL,
      7: () => { memory.writeU32(arg(1), get().paths.length); return S_OK; }, // GetCount
      8: () => { // GetItemAt(index, item)
        const path = get().paths[arg(1)];
        memory.writeU32(arg(2), path === undefined ? 0 : this.create(path));
        return path === undefined ? E_FAIL : S_OK;
      },
    }));

    // (path, bind context, interface, item)
    emu.registerDll('SHELL32.DLL').register('SHCreateItemFromParsingName', 4, () => {
      const result = arg(3);
      if (!arg(0) || !result) return E_INVALIDARG;
      const known = readGuid(emu, arg(2)) === IID_ISHELLITEM;
      memory.writeU32(result, known ? this.create(emu.resolvePath(memory.readUTF16String(arg(0)))) : 0);
      return known ? S_OK : E_NOTIMPL;
    });
  }

  create(path: string): number { return this.items.create({ references: 1, path }); }
  createArray(paths: string[]): number { return this.arrays.create({ references: 1, paths }); }
  pathOf(address: number): string | undefined { return this.items.get(address)?.path; }
}
