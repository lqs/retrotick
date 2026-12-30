import type { Emulator } from '../emulator';
import type { IconImage } from '../../pe/decode-icon';
import { createImageList, imageList } from './image-list';
import type { IconInfo } from './user32/icon';

const SHGFI_SMALLICON = 1, SHGFI_OPENICON = 2, SHGFI_PIDL = 8, SHGFI_USEFILEATTRIBUTES = 0x10, SHGFI_ICON = 0x100;
const SHGFI_DISPLAYNAME = 0x200, SHGFI_TYPENAME = 0x400, SHGFI_ATTRIBUTES = 0x800, SHGFI_EXETYPE = 0x2000, SHGFI_SYSICONINDEX = 0x4000;
const FILE_ATTRIBUTE_DIRECTORY = 0x10, SFGAO_FOLDER = 0x20000000, SFGAO_FILESYSTEM = 0x40000000;
const MAX_PATH = 260, TYPE_NAME_LENGTH = 80, ICON_INDEX = 4, ATTRIBUTES = 8, DISPLAY_NAME = 12;
const SMALL = 16, LARGE = 32;

/** 16 × 16 pictures, one letter per pixel; dots are transparent */
const COLORS: Record<string, [number, number, number]> = {
  k: [0, 0, 0], g: [128, 128, 128], s: [192, 192, 192], w: [255, 255, 255], y: [255, 239, 140], o: [190, 150, 40], b: [0, 0, 128], c: [0, 128, 128], t: [90, 170, 220],
};
const FOLDER = ['................', '................', '..oooo..........', '.oyyyyo.........', '.oyyyyyooooooo..', '.oyyyyyyyyyyyok.', '.owwwwwwwwwwyok.', '.owyyyyyyyyyyok.',
  '.owyyyyyyyyyyok.', '.owyyyyyyyyyyok.', '.owyyyyyyyyyyok.', '.owyyyyyyyyyyok.', '.oooooooooooook.', '..kkkkkkkkkkkkk.', '................', '................'];
const OPEN_FOLDER = ['................', '................', '..oooo..........', '.oyyyyo.........', '.oyyyyyoooooo...', '.oyyyyyyyyyyok..', '.oyyyyyyyyyyok..', '.oyoooooooooooo.',
  '.oywwwwwwwwwwyo.', '.oowyyyyyyyyyok.', '.oowyyyyyyyyyok.', '.ooyyyyyyyyyok..', '.oooooooooooook.', '..kkkkkkkkkkkk..', '................', '................'];
const DOCUMENT = ['..ggggggggg.....', '..gwwwwwwwkk....', '..gwwwwwwwkwk...', '..gwwwwwwwkkkk..', '..gwwwwwwwwwwk..', '..gwggggggggwk..', '..gwwwwwwwwwwk..', '..gwggggggggwk..',
  '..gwwwwwwwwwwk..', '..gwggggggggwk..', '..gwwwwwwwwwwk..', '..gwgggggwwwwk..', '..gwwwwwwwwwwk..', '..gwwwwwwwwwwk..', '..kkkkkkkkkkkk..', '................'];
const PROGRAM = ['................', '.gggggggggggggk.', '.gbbbbbbbbsbsbk.', '.gbbbbbbbbbbbbk.', '.gwwwwwwwwwwwwk.', '.gwwwwwwwwwwwwk.', '.gwwwwwwwwwwwwk.', '.gwwwwwwwwwwwwk.',
  '.gwwwwwwwwwwwwk.', '.gwwwwwwwwwwwwk.', '.gwwwwwwwwwwwwk.', '.gwwwwwwwwwwwwk.', '.kkkkkkkkkkkkkk.', '................', '................', '................'];
const DRIVE = ['................', '................', '................', '...ggggggggggg..', '..gwwwwwwwwwggk.', '.gwwwwwwwwwggsk.', '.gsssssssssgssk.', '.gsssssssssgssk.',
  '.gskkkkkkksgssk.', '.gsssssssysgsk..', '.gsssssssssgk...', '.kkkkkkkkkkk....', '................', '................', '................', '................'];
const COMPUTER = ['................', '..ggggggggggg...', '..gsssssssssgk..', '..gskkkkkkkwgk..', '..gskttttttwgk..', '..gskttttttwgk..', '..gskttttttwgk..', '..gskttttttwgk..',
  '..gswwwwwwwwgk..', '..ggggggggggkk..', '.gggggggggggggk.', '.gsssssssckkssk.', '.gssssssssssssk.', '.kkkkkkkkkkkkkk.', '................', '................'];
const DESKTOP = ['................', '..kkkkkkkkkkkk..', '..kcccccccccck..', '..kcwwwwwwwcck..', '..kcwggggwwcck..', '..kcwwwwwwwcck..', '..kcwggggwwcck..', '..kcwwwwwwwcck..',
  '..kcccccccccck..', '..kkkkkkkkkkkk..', '......gssk......', '....gggssggk....', '....kkkkkkkk....', '................', '................', '................'];
const PICTURES = [DOCUMENT, FOLDER, OPEN_FOLDER, PROGRAM, DRIVE, COMPUTER, DESKTOP];
const [ICON_DOCUMENT, ICON_FOLDER, ICON_OPEN_FOLDER, ICON_PROGRAM, ICON_DRIVE, ICON_COMPUTER, ICON_DESKTOP] = PICTURES.keys();

function picture(rows: string[], size: number): IconImage {
  const pixels = new Uint8ClampedArray(size * size * 4), scale = size / SMALL;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const color = COLORS[rows[Math.floor(y / scale)][Math.floor(x / scale)]];
    if (color) pixels.set([...color, 255], (y * size + x) * 4);
  }
  return { width: size, height: size, hotspotX: 0, hotspotY: 0, pixels, inverted: null };
}

/** How the shell namespace describes an item list */
export interface ShellItems {
  read(list: number): string[];
  path(items: string[]): string;
  name(items: string[]): string;
  isComputer(items: string[]): boolean;
  isFolder(items: string[]): boolean;
  fromPath(path: string): string[];
}

/** SHGetFileInfo: icons, names and kinds of files */
export function registerFileInfo(emu: Emulator, shell: ShellItems): void {
  const shell32 = emu.registerDll('SHELL32.DLL'), { memory } = emu;
  const lists = new Map<number, number>();
  const systemList = (size: number): number => {
    let handle = lists.get(size);
    if (!handle || !imageList(emu, handle)) {
      handle = createImageList(emu, size, size);
      const pictures = PICTURES.map(rows => picture(rows, size));
      Object.assign(imageList(emu, handle)!, { pictures, images: pictures.map(() => undefined) });
      lists.set(size, handle);
    }
    return handle;
  };

  const getFileInfo = (wide: boolean) => (): number => { // (path or list, attributes, result, size, flags)
    const [target, attributes, out, , flags] = [0, 1, 2, 3, 4].map(i => emu.readArg(i));
    if (flags & SHGFI_EXETYPE) return 0;
    const items = flags & SHGFI_PIDL ? shell.read(target) : shell.fromPath(wide ? memory.readUTF16String(target) : memory.readCString(target));
    const path = shell.path(items), drive = path.length <= 3 && items.length > 1, computer = shell.isComputer(items), virtual = !items.length || computer, given = !!(flags & SHGFI_USEFILEATTRIBUTES);
    if (!given && !drive && !virtual && !emu.fs.getVirtualDirListing(path, emu.additionalFiles).length) return 0;
    const folder = given ? !!(attributes & FILE_ATTRIBUTE_DIRECTORY) : shell.isFolder(items), extension = /\.([^.\\]+)$/.exec(path)?.[1].toUpperCase();
    const icon = !items.length ? ICON_DESKTOP : computer ? ICON_COMPUTER : drive ? ICON_DRIVE
      : folder ? flags & SHGFI_OPENICON ? ICON_OPEN_FOLDER : ICON_FOLDER : extension === 'EXE' || extension === 'COM' ? ICON_PROGRAM : ICON_DOCUMENT;
    const type = drive ? 'Local Disk' : virtual ? 'System Folder' : folder ? 'File Folder' : extension === 'EXE' ? 'Application' : extension ? `${extension} File` : 'File';
    const write = (at: number, text: string, room: number) => {
      if (wide) memory.writeUTF16String(at, text.slice(0, room - 1)); else memory.writeCString(at, text.slice(0, room - 1));
    };
    const list = systemList(flags & SHGFI_SMALLICON ? SMALL : LARGE);
    if (out) {
      if (flags & SHGFI_ICON) memory.writeU32(out, emu.handles.alloc('icon', { image: imageList(emu, list)!.pictures[icon] } satisfies IconInfo));
      if (flags & (SHGFI_ICON | SHGFI_SYSICONINDEX)) memory.writeU32(out + ICON_INDEX, icon);
      if (flags & SHGFI_ATTRIBUTES) memory.writeU32(out + ATTRIBUTES, (folder ? SFGAO_FOLDER : 0) | (virtual ? 0 : SFGAO_FILESYSTEM));
      if (flags & SHGFI_DISPLAYNAME) write(out + DISPLAY_NAME, shell.name(items), MAX_PATH);
      if (flags & SHGFI_TYPENAME) write(out + DISPLAY_NAME + MAX_PATH * (wide ? 2 : 1), type, TYPE_NAME_LENGTH);
    }
    return flags & SHGFI_SYSICONINDEX ? list : 1;
  };
  shell32.register('SHGetFileInfo', 5, getFileInfo(false));
  shell32.register('SHGetFileInfoA', 5, getFileInfo(false));
  shell32.register('SHGetFileInfoW', 5, getFileInfo(true));
}
