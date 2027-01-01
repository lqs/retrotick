import type { Emulator } from '../../emulator';
import type { IconInfo } from '../user32/icon';
import type { Maker } from '../ole/class-objects';
import { SYS_COLORS } from '../types';
import { CLSID_STDFONT, CLSID_STDPICTURE, E_INVALIDARG, E_NOTIMPL, S_OK } from './constants';
import { createFonts, type Fonts } from './font';
import { createPictures, type Pictures } from './picture';

const all = new WeakMap<Emulator, { fonts: Fonts; pictures: Pictures }>();

function standardObjects(emu: Emulator): { fonts: Fonts; pictures: Pictures } {
  let objects = all.get(emu);
  if (!objects) all.set(emu, objects = { fonts: createFonts(emu), pictures: createPictures(emu) });
  return objects;
}

/** What makes an object of the classes of fonts and pictures; null for others */
export function standardClass(emu: Emulator, clsid: string): Maker | null {
  if (clsid === CLSID_STDFONT) return (iid, result) => standardObjects(emu).fonts.create(0, iid, result);
  if (clsid === CLSID_STDPICTURE) return (iid, result) => standardObjects(emu).pictures.create(0, iid, true, result);
  return null;
}

/** An OLE color: a COLORREF, or the number of a color of the system */
const SYSTEM_COLOR = 0x80, PALETTE_KINDS = [0, 1, 2];

export function registerStandardObjects(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu;

  oleaut32.register('OleCreateFontIndirect', 3, () => standardObjects(emu).fonts.create(emu.readArg(0), emu.readArg(1), emu.readArg(2)));
  oleaut32.register('OleCreatePictureIndirect', 4, () => // (description, iid, owned, result)
    standardObjects(emu).pictures.create(emu.readArg(0), emu.readArg(1), emu.readArg(2) !== 0, emu.readArg(3)));
  const loadPicture = (args: number) => () =>
    standardObjects(emu).pictures.load(emu.readArg(0), emu.readArg(1), emu.readArg(3), emu.readArg(args - 1), args * 4);
  oleaut32.register('OleLoadPicture', 5, loadPicture(5)); // (stream, size, runtime, iid, result)
  oleaut32.register('OleLoadPictureEx', 8, loadPicture(8)); // the same with the wanted width and height of an icon, and flags, before the result
  oleaut32.register('OleIconToCursor', 2, () => { // (instance, icon)
    const icon = emu.handles.get<IconInfo>(emu.readArg(1));
    return icon ? emu.handles.alloc('cursor', { ...icon } satisfies IconInfo) : 0;
  });
  oleaut32.register('OleTranslateColor', 3, () => { // (color, palette, COLORREF)
    const color = emu.readArg(0), kind = color >>> 24, result = emu.readArg(2);
    const system = kind === SYSTEM_COLOR ? SYS_COLORS[color & 0xFFFF] : undefined;
    if (kind === SYSTEM_COLOR ? system === undefined : !PALETTE_KINDS.includes(kind)) return E_INVALIDARG;
    if (result) memory.writeU32(result, system ?? color);
    return S_OK;
  });
  oleaut32.register('OleCreatePropertyFrame', 11, () => E_NOTIMPL);
  oleaut32.register('OleCreatePropertyFrameIndirect', 1, () => E_NOTIMPL);
}
