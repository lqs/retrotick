import type { Emulator } from '../../emulator';
import { encodeMBCS } from '../../memory';
import { parseGuid } from '../ole/com-helpers';
import { allocBstr, readBstr } from './bstr';
import { ComParts, connectionParts, dispatchPart, newShared, notifyChange, persistPart, readStream, type Property, type Shared } from './com-parts';
import { CLSID_STDFONT, E_INVALIDARG, HIMETRIC_INCH, IID, S_FALSE, S_OK, VT } from './constants';
import { readNumber, writeNumber } from './convert';

const SIZEOF_LOGFONTW = 92, LF_FACE = 28, LF_FACE_CHARS = 31;
const FW_NORMAL = 400, FW_BOLD = 700, BOLDER_THAN = 550;
const LOGPIXELSY = 96, POINTS_INCH = 72;
const DISPID = { NAME: 0, SIZE: 2, BOLD: 3, ITALIC: 4, UNDERLINE: 5, STRIKE: 6, WEIGHT: 7, CHARSET: 8 } as const;
/** How a font is stored: version, charset, style, weight, size in 1/10000 points, and its name with the length before it */
const STORED_VERSION = 1, STORED_HEADER = 11, STORED_ITALIC = 2, STORED_UNDERLINE = 4, STORED_STRIKE = 8, SIZE_SCALE = 10000;

interface Look { name: string; size: number; weight: number; italic: boolean; underline: boolean; strike: boolean; charset: number }
interface Font extends Shared { look: Look; handle: number; pixelsPerInch: number }

export interface Fonts {
  create: (description: number, iid: number, result: number) => number;
}

/** The standard font object of OLE */
export function createFonts(emu: Emulator): Fonts {
  const { memory } = emu, arg = (i: number) => emu.readArg(i);
  const gdi = (name: string, ...args: number[]) => emu.callApi(`GDI32.DLL:${name}`, ...args);

  const forget = (font: Font) => { if (font.handle) gdi('DeleteObject', font.handle); font.handle = 0; };
  const handleOf = (font: Font): number => {
    if (font.handle) return font.handle;
    const { look } = font, at = emu.allocHeap(SIZEOF_LOGFONTW);
    memory.fill(at, SIZEOF_LOGFONTW, 0);
    memory.writeU32(at, -Math.round(look.size * font.pixelsPerInch / POINTS_INCH) >>> 0);
    memory.writeU32(at + 16, look.weight);
    [look.italic ? 1 : 0, look.underline ? 1 : 0, look.strike ? 1 : 0, look.charset & 0xFF].forEach((value, i) => memory.writeU8(at + 20 + i, value));
    memory.writeUTF16String(at + LF_FACE, look.name.slice(0, LF_FACE_CHARS));
    font.handle = gdi('CreateFontIndirectW', at);
    emu.heapAllocSizes.delete(at);
    return font.handle;
  };
  const change = (font: Font, part: Partial<Look>, property: number): number | undefined => {
    Object.assign(font.look, part);
    forget(font);
    return notifyChange(emu, font, property);
  };
  const create = (look: Look): Font => ({ ...newShared(), look, handle: 0, pixelsPerInch: LOGPIXELSY });

  const flag = (name: string, id: number, read: (look: Look) => boolean, part: (on: boolean) => Partial<Look>): Property<Font> => ({
    name, id, type: VT.BOOL, get: font => (read(font.look) ? -1 : 0), put: (font, value) => change(font, part(!!Number(value)), id),
  });
  const number = (name: string, id: number, type: number, key: 'size' | 'weight' | 'charset'): Property<Font> => ({
    name, id, type, get: font => font.look[key], put: (font, value) => (Number(value) >= 0 ? change(font, { [key]: Number(value) }, id) : E_INVALIDARG),
  });
  // In the order of the methods of IFont
  const properties: Property<Font>[] = [
    { name: 'name', id: DISPID.NAME, type: VT.BSTR, get: font => font.look.name, put: (font, value) => change(font, { name: String(value) }, DISPID.NAME) },
    number('size', DISPID.SIZE, VT.CY, 'size'),
    flag('bold', DISPID.BOLD, look => look.weight > BOLDER_THAN, on => ({ weight: on ? FW_BOLD : FW_NORMAL })),
    flag('italic', DISPID.ITALIC, look => look.italic, italic => ({ italic })),
    flag('underline', DISPID.UNDERLINE, look => look.underline, underline => ({ underline })),
    flag('strikethrough', DISPID.STRIKE, look => look.strike, strike => ({ strike })),
    number('weight', DISPID.WEIGHT, VT.I2, 'weight'),
    number('charset', DISPID.CHARSET, VT.I2, 'charset'),
  ];

  /** IFont has BOOL for what IDispatch calls VARIANT_BOOL */
  const getter = (get: () => Font, { type, get: read }: Property<Font>) => (): number => {
    const value = read(get()), at = arg(1);
    if (type === VT.BSTR) memory.writeU32(at, allocBstr(emu, String(value)));
    else if (type === VT.BOOL) memory.writeU32(at, value ? 1 : 0);
    else writeNumber(emu, type, at, Number(value));
    return S_OK;
  };
  let scratch = 0;
  const putter = (get: () => Font, { type, put }: Property<Font>) => (): number | undefined => {
    if (type === VT.BSTR) return put!(get(), readBstr(emu, arg(1)));
    if (type !== VT.CY) return put!(get(), type === VT.I2 ? arg(1) << 16 >> 16 : arg(1));
    scratch ||= emu.allocHeap(8);
    memory.writeU32(scratch, arg(1));
    memory.writeU32(scratch + 4, arg(2));
    return put!(get(), readNumber(emu, VT.CY, scratch));
  };

  const load = (font: Font, stream: number) => readStream(emu, stream, STORED_HEADER, header => {
    if (header.length < STORED_HEADER || header[0] !== STORED_VERSION) return E_INVALIDARG;
    const view = new DataView(header.buffer), style = header[3];
    return readStream(emu, stream, header[10], name => {
      const at = emu.allocHeap(name.length + 1);
      memory.copyFrom(at, name);
      memory.writeU8(at + name.length, 0);
      forget(font);
      font.look = {
        name: memory.readCString(at), size: view.getUint32(6, true) / SIZE_SCALE, weight: view.getUint16(4, true), charset: view.getUint16(1, true),
        italic: !!(style & STORED_ITALIC), underline: !!(style & STORED_UNDERLINE), strike: !!(style & STORED_STRIKE),
      };
      emu.heapAllocSizes.delete(at);
      return S_OK;
    });
  });
  const save = ({ look }: Font): Uint8Array => {
    const name = encodeMBCS(look.name), bytes = new Uint8Array(STORED_HEADER + name.length), view = new DataView(bytes.buffer);
    bytes[0] = STORED_VERSION;
    view.setUint16(1, look.charset, true);
    bytes[3] = (look.italic ? STORED_ITALIC : 0) | (look.underline ? STORED_UNDERLINE : 0) | (look.strike ? STORED_STRIKE : 0);
    view.setUint16(4, look.weight, true);
    view.setUint32(6, Math.round(look.size * SIZE_SCALE), true);
    bytes[10] = name.length;
    bytes.set(name, STORED_HEADER);
    return bytes;
  };

  const fonts: ComParts<Font> = new ComParts<Font>(emu, 'IFont', [{
    iids: [IID.FONT], args: [3, 1, 1, ...properties.flatMap(({ type }) => [2, type === VT.CY ? 3 : 2]), 2, 2, 2, 3, 2, 2, 2, 2],
    methods: get => ({
      ...Object.fromEntries(properties.flatMap((property, i) => [[3 + i * 2, getter(get, property)], [4 + i * 2, putter(get, property)]])),
      19: () => { memory.writeU32(arg(1), handleOf(get())); return S_OK; }, // get_hFont
      20: () => { // Clone
        const copy = { ...create({ ...get().look }), pixelsPerInch: get().pixelsPerInch };
        memory.writeU32(arg(1), fonts.address(copy, IID.FONT));
        return S_OK;
      },
      21: () => { // IsEqual
        const other = fonts.find(arg(1));
        return other && JSON.stringify(other.look) === JSON.stringify(get().look) ? S_OK : S_FALSE;
      },
      22: () => { // SetRatio(logical, himetric)
        const logical = arg(1) | 0, himetric = arg(2) | 0;
        if (!logical || !himetric) return E_INVALIDARG;
        forget(get());
        get().pixelsPerInch = logical * HIMETRIC_INCH / himetric;
        return S_OK;
      },
      23: () => { // QueryTextMetrics
        const hdc = gdi('CreateCompatibleDC', 0), before = gdi('SelectObject', hdc, handleOf(get()));
        gdi('GetTextMetricsW', hdc, arg(1));
        gdi('SelectObject', hdc, before);
        gdi('DeleteDC', hdc);
        return S_OK;
      },
      24: () => S_OK, 25: () => S_OK, 26: () => S_OK, // AddRefHfont, ReleaseHfont, SetHdc
    }),
  }, dispatchPart(emu, IID.FONT_DISPATCH, properties), persistPart(emu, parseGuid(CLSID_STDFONT)!, load, save), ...connectionParts(emu, () => fonts)], forget);

  return {
    create: (description, iid, result) => { // FONTDESC: size, name, size in points, weight, charset, italic, underline, strikethrough
      const look: Look = { name: 'MS Sans Serif', size: 8.25, weight: FW_NORMAL, italic: false, underline: false, strike: false, charset: 0 };
      if (description) {
        const on = (offset: number) => memory.readU32(description + offset) !== 0;
        Object.assign(look, {
          name: memory.readUTF16String(memory.readU32(description + 4)), size: readNumber(emu, VT.CY, description + 8),
          weight: memory.readU16(description + 16), charset: memory.readU16(description + 18), italic: on(20), underline: on(24), strike: on(28),
        });
      }
      return fonts.hand(create(look), iid, result);
    },
  };
}
