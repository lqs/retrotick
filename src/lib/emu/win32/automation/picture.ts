import type { Emulator } from '../../emulator';
import { parseGuid } from '../ole/com-helpers';
import { ComParts, connectionParts, dispatchPart, newShared, notifyChange, persistPart, readStream, writeStream, type Shared } from './com-parts';
import { CLSID_STDPICTURE, E_INVALIDARG, HIMETRIC_INCH, IID, S_OK, VT } from './constants';
import { PICTYPE, PIXELS_INCH, readPicture, type Content } from './picture-data';

const CTL_E_INVALIDPICTURE = 0x800A01E1, E_FAIL = 0x80004005;
/** In front of a stored picture: this, and the size of the file that follows */
const STORED_MAGIC = 0x746C, STORED_HEADER = 8;
const PICTURE_SCALABLE = 1, PICTURE_TRANSPARENT = 2;
const SRCCOPY = 0xCC0020, DI_NORMAL = 3, MM_ANISOTROPIC = 8;
const DISPID_HANDLE = 0, DISPID_PALETTE = 2, DISPID_TYPE = 3, DISPID_WIDTH = 4, DISPID_HEIGHT = 5;
const CHUNK = 0x10000;

interface Picture extends Shared { content: Content; palette: number; owned: boolean; file: Uint8Array | null; keepOriginal: boolean; selectedIn: number }

export interface Pictures {
  create: (description: number, iid: number, owned: boolean, result: number) => number;
  /** OleLoadPicture(stream, size, runtime, iid, result) */
  load: (stream: number, size: number, iid: number, result: number, stackBytes: number) => number | undefined;
}

/** The standard picture object of OLE: a bitmap, icon or metafile */
export function createPictures(emu: Emulator): Pictures {
  const { memory } = emu, arg = (i: number) => emu.readArg(i);
  const gdi = (name: string, ...args: number[]) => emu.callApi(`GDI32.DLL:${name}`, ...args);
  const give = (at: number, value: number) => { memory.writeU32(at, value); return S_OK; };

  const create = (content: Content, owned: boolean, file: Uint8Array | null = null): Picture =>
    ({ ...newShared(), content, owned, file, palette: 0, keepOriginal: true, selectedIn: 0 });
  const empty = (): Content => ({ type: PICTYPE.NONE, handle: 0, width: 0, height: 0 });
  const forget = ({ content, owned }: Picture) => {
    if (!owned || !content.handle) return;
    if (content.type === PICTYPE.ICON) emu.callApi('USER32.DLL:DestroyIcon', content.handle);
    else gdi(content.type === PICTYPE.METAFILE ? 'DeleteMetaFile' : 'DeleteObject', content.handle);
  };
  const isMetafile = ({ type }: Content) => type === PICTYPE.METAFILE || type === PICTYPE.ENHMETAFILE;
  const himetric = (content: Content, size: number) => (isMetafile(content) ? size : Math.round(size * HIMETRIC_INCH / PIXELS_INCH));

  const render = ({ content }: Picture): number => { // (hdc, x, y, width, height, and the same of the source, upwards, bounds)
    const [hdc, x, y, width, height] = [1, 2, 3, 4, 5].map(arg), from = [6, 7, 8, 9].map(i => (arg(i) | 0) * PIXELS_INCH / HIMETRIC_INCH);
    if (!(width | 0) || !(height | 0) || !from[2] || !from[3]) return E_INVALIDARG;
    if (content.type === PICTYPE.BITMAP) {
      const source = gdi('CreateCompatibleDC', hdc), before = gdi('SelectObject', source, content.handle);
      const [left, bottom, across, up] = from.map(Math.round);
      gdi('StretchBlt', hdc, x, y, width, height, source, left, content.height - bottom, across, -up, SRCCOPY);
      gdi('SelectObject', source, before);
      gdi('DeleteDC', source);
    } else if (content.type === PICTYPE.ICON) emu.callApi('USER32.DLL:DrawIconEx', hdc, x, y, content.handle, width, height, 0, 0, DI_NORMAL);
    else if (content.type === PICTYPE.METAFILE) {
      gdi('SaveDC', hdc);
      gdi('SetMapMode', hdc, MM_ANISOTROPIC);
      gdi('SetWindowOrgEx', hdc, 0, 0, 0);
      gdi('SetWindowExtEx', hdc, content.width, content.height, 0);
      gdi('SetViewportOrgEx', hdc, x, y, 0);
      gdi('SetViewportExtEx', hdc, width, height, 0);
      gdi('PlayMetaFile', hdc, content.handle);
      gdi('RestoreDC', hdc, -1);
    }
    return S_OK;
  };

  /** Go on with the contents of a picture file, as the last step of a handler */
  const decode = (file: Uint8Array, stackBytes: number, then: (content: Content | null) => number | undefined): number | undefined => {
    const found = file.length ? readPicture(emu, file) : empty();
    if (!(found instanceof Promise)) return then(found);
    let content: Content | null = null;
    const resume = emu.parkThen(() => then(content), stackBytes);
    if (!resume) return then(null);
    found.then(result => { content = result; resume(); });
    return undefined;
  };
  const readAll = (stream: number, size: number, before: Uint8Array, then: (file: Uint8Array) => number | undefined): number | undefined => {
    const wanted = Math.min(CHUNK, size - before.length);
    if (wanted <= 0) return then(before);
    return readStream(emu, stream, wanted, bytes => {
      const all = new Uint8Array(before.length + bytes.length);
      all.set(before);
      all.set(bytes, before.length);
      return bytes.length < wanted ? then(all) : readAll(stream, size, all, then);
    });
  };
  /** The picture file in a stream, which may have a header with its size */
  const readFile = (stream: number, size: number, then: (file: Uint8Array) => number | undefined) => readStream(emu, stream, STORED_HEADER, start => {
    const view = new DataView(start.buffer);
    if (start.length === STORED_HEADER && view.getUint32(0, true) === STORED_MAGIC) return readAll(stream, view.getUint32(4, true), new Uint8Array(0), then);
    return start.length < STORED_HEADER ? then(start) : readAll(stream, size || Infinity, start, then);
  });
  const load = (picture: Picture, stream: number) => readFile(stream, 0, file => decode(file, 8, content => {
    if (!content) return CTL_E_INVALIDPICTURE;
    forget(picture);
    Object.assign(picture, { content, file, owned: true });
    return S_OK;
  }));
  const save = ({ content, file }: Picture): Uint8Array | null => {
    if (!file && content.type > PICTYPE.NONE) return null;
    const bytes = new Uint8Array(STORED_HEADER + (file?.length ?? 0)), view = new DataView(bytes.buffer);
    view.setUint32(0, STORED_MAGIC, true);
    view.setUint32(4, file?.length ?? 0, true);
    if (file) bytes.set(file, STORED_HEADER);
    return bytes;
  };

  const pictures: ComParts<Picture> = new ComParts<Picture>(emu, 'IPicture', [{
    iids: [IID.PICTURE], args: [3, 1, 1, 2, 2, 2, 2, 2, 11, 2, 2, 4, 2, 2, 1, 4, 2],
    methods: get => ({
      3: () => give(arg(1), get().content.handle),
      4: () => give(arg(1), get().palette),
      5: () => { memory.writeU16(arg(1), get().content.type & 0xFFFF); return S_OK; },
      6: () => give(arg(1), himetric(get().content, get().content.width)),
      7: () => give(arg(1), himetric(get().content, get().content.height)),
      8: () => render(get()),
      9: () => { get().palette = arg(1); return notifyChange(emu, get(), DISPID_PALETTE); },
      10: () => give(arg(1), get().selectedIn),
      11: () => { // SelectPicture(hdc, hdc before, bitmap)
        const picture = get();
        if (picture.content.type !== PICTYPE.BITMAP) return E_FAIL;
        if (arg(2)) memory.writeU32(arg(2), picture.selectedIn);
        gdi('SelectObject', arg(1), picture.content.handle);
        picture.selectedIn = arg(1);
        if (arg(3)) memory.writeU32(arg(3), picture.content.handle);
        return S_OK;
      },
      12: () => give(arg(1), get().keepOriginal ? 1 : 0),
      13: () => { get().keepOriginal = arg(1) !== 0; return S_OK; },
      14: () => { get().file = null; return notifyChange(emu, get(), DISPID_HANDLE); }, // PictureChanged
      15: () => { // SaveAsFile(stream, copy, size)
        const { file, content } = get(), size = arg(3);
        if (!file) return content.type > PICTYPE.NONE ? E_FAIL : S_OK;
        return writeStream(emu, arg(1), file, () => { if (size) memory.writeU32(size, file.length); return S_OK; });
      },
      16: () => give(arg(1), isMetafile(get().content) ? PICTURE_SCALABLE | PICTURE_TRANSPARENT : get().content.type === PICTYPE.ICON ? PICTURE_TRANSPARENT : 0),
    }),
  }, dispatchPart(emu, IID.PICTURE_DISPATCH, [
    { name: 'handle', id: DISPID_HANDLE, type: VT.I4, get: ({ content }) => content.handle | 0 },
    { name: 'hpal', id: DISPID_PALETTE, type: VT.I4, get: ({ palette }) => palette | 0 },
    { name: 'type', id: DISPID_TYPE, type: VT.I2, get: ({ content }) => content.type },
    { name: 'width', id: DISPID_WIDTH, type: VT.I4, get: ({ content }) => himetric(content, content.width) },
    { name: 'height', id: DISPID_HEIGHT, type: VT.I4, get: ({ content }) => himetric(content, content.height) },
  ]), persistPart(emu, parseGuid(CLSID_STDPICTURE)!, load, save), ...connectionParts(emu, () => pictures)], forget);

  /** PICTDESC: size, type, handle, and the palette of a bitmap or the size of a metafile */
  const describe = (at: number): Content => {
    const type = memory.readI32(at + 4), handle = memory.readU32(at + 8);
    if (type === PICTYPE.METAFILE) return { type, handle, width: memory.readI32(at + 12), height: memory.readI32(at + 16) };
    const object = emu.handles.get<{ width?: number; height?: number; image?: { width: number; height: number } }>(handle);
    const size = object?.image ?? object;
    return { type, handle, width: size?.width ?? 0, height: size?.height ?? 0 };
  };
  return {
    create: (description, iid, owned, result) => {
      const picture = create(description ? describe(description) : { ...empty(), type: PICTYPE.UNINITIALIZED }, owned);
      if (picture.content.type === PICTYPE.BITMAP) picture.palette = memory.readU32(description + 12);
      return pictures.hand(picture, iid, result);
    },
    load: (stream, size, iid, result, stackBytes) => {
      memory.writeU32(result, 0);
      const done = (file: Uint8Array) => decode(file, stackBytes, content => (content ? pictures.hand(create(content, true, file), iid, result) : CTL_E_INVALIDPICTURE));
      return stream ? readFile(stream, size, done) : pictures.hand(create({ ...empty(), type: PICTYPE.UNINITIALIZED }, true), iid, result);
    },
  };
}
