import { isRtf, rtfOfText, textOfRtf } from '../../../rtf';
import type { Emulator } from '../../emulator';
import { decodeMBCS, encodeMBCS } from '../../memory';
import { createComObject } from '../com-object';
import { WM_GETTEXT, WM_GETTEXTLENGTH, WM_SETTEXT } from '../types';
import type { WindowInfo } from './types';

// The rich edit control for programs that come without RICHED20.DLL. The whole text has one format, and there are no objects in it.

const EM_CANPASTE = 0x432, EM_EXGETSEL = 0x434, EM_EXLIMITTEXT = 0x435, EM_EXLINEFROMCHAR = 0x436, EM_EXSETSEL = 0x437, EM_FINDTEXT = 0x438, EM_FORMATRANGE = 0x439;
const EM_GETCHARFORMAT = 0x43A, EM_GETEVENTMASK = 0x43B, EM_GETOLEINTERFACE = 0x43C, EM_GETPARAFORMAT = 0x43D, EM_GETSELTEXT = 0x43E, EM_SELECTIONTYPE = 0x442, EM_SETBKGNDCOLOR = 0x443;
const EM_SETCHARFORMAT = 0x444, EM_SETEVENTMASK = 0x445, EM_SETOLECALLBACK = 0x446, EM_SETPARAFORMAT = 0x447, EM_SETTARGETDEVICE = 0x448, EM_STREAMIN = 0x449, EM_STREAMOUT = 0x44A;
const EM_GETTEXTRANGE = 0x44B, EM_SETOPTIONS = 0x44D, EM_GETOPTIONS = 0x44E, EM_FINDTEXTEX = 0x44F, EM_SETUNDOLIMIT = 0x452, EM_GETTEXTEX = 0x45E, EM_GETTEXTLENGTHEX = 0x45F, EM_SETTEXTEX = 0x461;
const EM_SETLANGOPTIONS = 0x478, EM_GETLANGOPTIONS = 0x479, EM_FINDTEXTW = 0x47B, EM_FINDTEXTEXW = 0x47C, EM_SETTYPOGRAPHYOPTIONS = 0x4CA;
const EM_SETSEL = 0xB1, EM_LINEFROMCHAR = 0xC9, EM_LIMITTEXT = 0xC5;
const FIRST_MESSAGE = 0x432, LAST_MESSAGE = 0x4FF;

const SF_TEXT = 1, SF_RTF = 2, SF_UNICODE = 0x10, SFF_SELECTION = 0x8000, STREAM_BLOCK = 4096;
const SCF_SELECTION = 1, SCF_ALL = 4, SEL_TEXT = 1, SEL_MULTICHAR = 4, FR_DOWN = 1, FR_WHOLEWORD = 2, FR_MATCHCASE = 4;
const GT_USECRLF = 1, GT_SELECTION = 2, GTL_USECRLF = 1, GTL_NUMBYTES = 0x10, ST_SELECTION = 2, CP_UNICODE = 1200;
const ECOOP_OR = 2, ECOOP_AND = 3, ECOOP_XOR = 4;
const CFE_BOLD = 1, CFE_ITALIC = 2, CFE_UNDERLINE = 4, CFE_STRIKEOUT = 8, CFE_AUTOCOLOR = 0x40000000, CFM_COLOR = 0x40000000, CFM_FACE = 0x20000000, CFM_SIZE = 0x80000000, CFM_CHARSET = 0x08000000;
const CFM_ALL = (CFM_COLOR | CFM_FACE | CFM_SIZE | CFM_CHARSET | CFE_BOLD | CFE_ITALIC | CFE_UNDERLINE | CFE_STRIKEOUT) >>> 0;
const FACE_LENGTH = 32, SIZEOF_CHARFORMATW = 92, SIZEOF_CHARFORMAT2W = 116, TWIPS_PER_PIXEL = 15, TWIPS_PER_HALF_POINT = 10, FW_NORMAL = 400, FW_BOLD = 700;
/** The mask bit, place and size of every field of a PARAFORMAT; the last are the tab stops with their number */
const PARAGRAPH_FIELDS = [[0x20, 8, 2], [1, 12, 4], [2, 16, 4], [4, 20, 4], [8, 24, 2], [0x10, 26, 130]];
const PFM_ALL = 0x8000003F, SIZEOF_PARAFORMAT = 156, PFA_LEFT = 1, PARAGRAPH_ALIGNMENT = 24;
const OLE_ARGUMENTS = [3, 1, 1, 2, 1, 1, 4, 2, 4, 3, 3, 3, 3, 2, 3, 1, 2, 4, 4], OLE_GET_CLIENT_SITE = 3;
const E_NOTIMPL = 0x80004001;

interface RichState { face: string; height: number; effects: number; color: number; charset: number; paragraph: Uint8Array; eventMask: number; options: number; languages: number; ole?: number }

const states = new WeakMap<WindowInfo, RichState>();
function stateOf(wnd: WindowInfo): RichState {
  let state = states.get(wnd);
  if (!state) {
    const paragraph = new Uint8Array(SIZEOF_PARAFORMAT);
    paragraph[PARAGRAPH_ALIGNMENT] = PFA_LEFT;
    states.set(wnd, state = { face: 'Microsoft Sans Serif', height: 200, effects: CFE_AUTOCOLOR, color: 0, charset: 1, paragraph, eventMask: 0, options: 0, languages: 0 });
  }
  return state;
}

export const isRichEdit = (className: string): boolean => /^RICHEDIT(20[AW]|50W)?$/i.test(className);

type Send = (message: number, wParam: number, lParam: number) => number;

/** Messages of a rich edit control that an edit control does not know, or not in this way; null for the others */
export function richEditMessage(emu: Emulator, wnd: WindowInfo, message: number, wParam: number, lParam: number, wide: boolean, send: Send): number | null {
  const isText = message === WM_SETTEXT || message === WM_GETTEXT || message === WM_GETTEXTLENGTH;
  if (!isText && (message < FIRST_MESSAGE || message > LAST_MESSAGE)) return null;
  const { memory } = emu, state = stateOf(wnd), text = wnd.title ?? '', field = wnd.domInput, isWideControl = /W$/i.test(wnd.classInfo.baseClassName ?? wnd.classInfo.className);
  const selection = (): [number, number] => {
    const [start, end] = (field ? [field.selectionStart, field.selectionEnd] : [wnd.editSelStart, wnd.editSelEnd]).map(at => at ?? text.length);
    return [Math.min(start, end), Math.max(start, end)];
  };
  const range = (at: number): [number, number] => {
    const start = memory.readI32(at), end = memory.readI32(at + 4);
    return [Math.max(0, Math.min(start, text.length)), end < 0 ? text.length : Math.min(end, text.length)];
  };
  const replace = (added: string, isSelection: boolean): void => {
    const [start, end] = isSelection ? selection() : [0, text.length], at = isSelection ? start + added.length : 0;
    wnd.title = text.slice(0, start) + added + text.slice(end);
    wnd.editSelStart = wnd.editSelEnd = at;
    if (field) { field.value = wnd.title; field.setSelectionRange(at, at); }
    emu.notifyControlOverlays();
  };
  const plain = (source: string): string => (isRtf(source) ? textOfRtf(source, bytes => decodeMBCS(bytes)) : source).replace(/\r\n?/g, '\n');
  const write = (at: number, value: string, isWide: boolean): number => {
    if (isWide) memory.writeUTF16String(at, value); else memory.writeCString(at, value);
    return value.length;
  };
  const withBreaks = (value: string, both: boolean) => value.replace(/\n/g, both ? '\r\n' : '\r');
  const read = (at: number, isWide: boolean) => (!at ? '' : isWide ? memory.readUTF16String(at) : memory.readCString(at));

  switch (message) {
    case WM_SETTEXT: replace(plain(read(lParam, wide)), false); return 1;
    case WM_GETTEXTLENGTH: { const all = withBreaks(text, true); return wide ? all.length : encodeMBCS(all).length; }
    case WM_GETTEXT: {
      const all = withBreaks(text, true);
      if (!lParam || !wParam) return 0;
      return wide ? write(lParam, all.slice(0, wParam - 1), true) : memory.writeAnsi(lParam, all, wParam);
    }
    case EM_CANPASTE: return emu._clipboardText ? 1 : 0;
    case EM_EXGETSEL: selection().forEach((at, i) => memory.writeU32(lParam + i * 4, at)); return 0;
    case EM_EXSETSEL: { const [start, end] = range(lParam); send(EM_SETSEL, start, end); return end; }
    case EM_EXLIMITTEXT: return send(EM_LIMITTEXT, lParam, 0);
    case EM_EXLINEFROMCHAR: return send(EM_LINEFROMCHAR, lParam, 0);
    case EM_FORMATRANGE: return text.length;
    case EM_SELECTIONTYPE: { const [start, end] = selection(); return start === end ? 0 : SEL_TEXT | (end - start > 1 ? SEL_MULTICHAR : 0); }
    case EM_GETSELTEXT: return write(lParam, withBreaks(text.slice(...selection()), false), isWideControl);
    case EM_GETTEXTRANGE: return write(memory.readU32(lParam + 8), withBreaks(text.slice(...range(lParam)), false), isWideControl);
    case EM_FINDTEXT: case EM_FINDTEXTEX: case EM_FINDTEXTW: case EM_FINDTEXTEXW: {
      const isWide = message >= EM_FINDTEXTW || isWideControl, wanted = plain(read(memory.readU32(lParam + 8), isWide));
      const found = find(text, wanted, memory.readI32(lParam), memory.readI32(lParam + 4), wParam);
      if (message === EM_FINDTEXTEX || message === EM_FINDTEXTEXW) [found, found < 0 ? -1 : found + wanted.length].forEach((at, i) => memory.writeU32(lParam + 12 + i * 4, at >>> 0));
      return found;
    }
    case EM_GETTEXTEX: {
      const [size, flags, codePage] = [0, 4, 8].map(offset => memory.readU32(wParam + offset));
      const part = withBreaks(flags & GT_SELECTION ? text.slice(...selection()) : text, !!(flags & GT_USECRLF));
      return codePage === CP_UNICODE ? write(lParam, part.slice(0, Math.max(0, (size >> 1) - 1)), true) : memory.writeAnsi(lParam, part, size);
    }
    case EM_GETTEXTLENGTHEX: {
      const flags = memory.readU32(wParam), all = withBreaks(text, !!(flags & GTL_USECRLF));
      if (memory.readU32(wParam + 4) !== CP_UNICODE) return encodeMBCS(all).length;
      return flags & GTL_NUMBYTES ? all.length * 2 : all.length;
    }
    case EM_SETTEXTEX: replace(plain(read(lParam, memory.readU32(wParam + 4) === CP_UNICODE)), !!(memory.readU32(wParam) & ST_SELECTION)); return 1;
    case EM_STREAMIN: {
      const source = streamIn(emu, lParam), isUnicode = !!(wParam & SF_UNICODE);
      const content = wParam & SF_RTF ? textOfRtf(Array.from(source, byte => String.fromCharCode(byte)).join(''), bytes => decodeMBCS(bytes))
        : isUnicode ? new TextDecoder('utf-16le').decode(source) : decodeMBCS(source);
      replace(content.replace(/\r\n?/g, '\n').replace(/\0+$/, ''), !!(wParam & SFF_SELECTION));
      return source.length;
    }
    case EM_STREAMOUT: {
      const part = wParam & SFF_SELECTION ? text.slice(...selection()) : text, { effects } = state;
      const isPlain = !!(wParam & SF_TEXT), all = isPlain ? withBreaks(part, true) : rtfOfText(part, {
        face: state.face, halfPoints: Math.round(state.height / TWIPS_PER_HALF_POINT), bold: !!(effects & CFE_BOLD), italic: !!(effects & CFE_ITALIC),
        underline: !!(effects & CFE_UNDERLINE), color: effects & CFE_AUTOCOLOR ? null : state.color,
      });
      return streamOut(emu, lParam, isPlain && wParam & SF_UNICODE ? utf16(all) : encodeMBCS(all));
    }
    case EM_GETCHARFORMAT: return readFormat(emu, state, lParam);
    case EM_SETCHARFORMAT: {
      const [start, end] = selection(), isPart = end > start && end - start < text.length;
      if (wParam & SCF_SELECTION && !(wParam & SCF_ALL) && isPart) return 0; // the format belongs to all of the text
      return writeFormat(emu, wnd, state, lParam);
    }
    case EM_GETPARAFORMAT:
      memory.copyFrom(lParam + 8, state.paragraph.subarray(8));
      memory.writeU32(lParam + 4, PFM_ALL);
      return PFM_ALL;
    case EM_SETPARAFORMAT: {
      const mask = memory.readU32(lParam + 4);
      for (const [bit, offset, size] of PARAGRAPH_FIELDS) if (mask & bit) state.paragraph.set(memory.slice(lParam + offset, size), offset);
      return 1;
    }
    case EM_GETEVENTMASK: return state.eventMask;
    case EM_SETEVENTMASK: { const before = state.eventMask; state.eventMask = lParam; return before; }
    case EM_GETOPTIONS: return state.options;
    case EM_SETOPTIONS: {
      const { options } = state;
      state.options = wParam === ECOOP_OR ? options | lParam : wParam === ECOOP_AND ? options & lParam : wParam === ECOOP_XOR ? options ^ lParam : lParam;
      return state.options;
    }
    case EM_GETLANGOPTIONS: return state.languages;
    case EM_SETLANGOPTIONS: state.languages = lParam; return 1;
    case EM_SETBKGNDCOLOR: wnd.colors = { ...wnd.colors, background: wParam ? undefined : css(lParam) }; emu.notifyControlOverlays(); return 0xFFFFFF;
    case EM_GETOLEINTERFACE: memory.writeU32(lParam, state.ole ??= oleInterface(emu)); return 1;
    case EM_SETOLECALLBACK: case EM_SETTARGETDEVICE: case EM_SETTYPOGRAPHYOPTIONS: return 1;
    case EM_SETUNDOLIMIT: return wParam;
    default: return 0;
  }
}

const css = (color: number): string => `rgb(${color & 0xFF},${color >> 8 & 0xFF},${color >> 16 & 0xFF})`;
const utf16 = (text: string): Uint8Array => new Uint8Array(Uint16Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)).buffer);

/** The place of a text between two others, looking backwards when the first is behind the second; -1 when there is none */
function find(text: string, wanted: string, first: number, last: number, flags: number): number {
  if (!wanted) return -1;
  const isDown = !!(flags & FR_DOWN), fold = (value: string) => (flags & FR_MATCHCASE ? value : value.toLowerCase()), [all, part] = [fold(text), fold(wanted)];
  const end = last < 0 ? (isDown ? text.length : 0) : last, isWord = (at: number) => /[\p{L}\p{N}_]/u.test(text[at] ?? '');
  const fits = (at: number) => !(flags & FR_WHOLEWORD) || (!isWord(at - 1) && !isWord(at + wanted.length));
  if (isDown) {
    for (let at = all.indexOf(part, first); at >= 0 && at + part.length <= end; at = all.indexOf(part, at + 1)) if (fits(at)) return at;
  } else {
    for (let at = first < part.length ? -1 : all.lastIndexOf(part, first - part.length); at >= end; at = at ? all.lastIndexOf(part, at - 1) : -1) if (fits(at)) return at;
  }
  return -1;
}

/** Let the program give all it has for an EDITSTREAM: cookie, error, callback (cookie, buffer, size, number of bytes) */
function streamIn(emu: Emulator, stream: number): Uint8Array {
  const { memory } = emu, blocks: number[] = [], buffer = emu.allocHeap(STREAM_BLOCK + 4), count = buffer + STREAM_BLOCK;
  for (;;) {
    memory.writeU32(count, 0);
    const error = emu.callCallback(memory.readU32(stream + 8), [memory.readU32(stream), buffer, STREAM_BLOCK, count]) ?? 0, size = Math.min(memory.readU32(count), STREAM_BLOCK);
    memory.writeU32(stream + 4, error);
    if (error || !size) break;
    for (const byte of memory.slice(buffer, size)) blocks.push(byte);
  }
  return Uint8Array.from(blocks);
}

function streamOut(emu: Emulator, stream: number, bytes: Uint8Array): number {
  const { memory } = emu, buffer = emu.allocHeap(STREAM_BLOCK + 4), count = buffer + STREAM_BLOCK;
  memory.writeU32(stream + 4, 0);
  let at = 0;
  while (at < bytes.length) {
    const block = bytes.subarray(at, at + STREAM_BLOCK);
    memory.copyFrom(buffer, block);
    memory.writeU32(count, 0);
    const error = emu.callCallback(memory.readU32(stream + 8), [memory.readU32(stream), buffer, block.length, count]) ?? 0, written = memory.readU32(count);
    memory.writeU32(stream + 4, error);
    if (error || !written) break;
    at += written;
  }
  return at;
}

const isWideFormat = (size: number): boolean => size === SIZEOF_CHARFORMATW || size === SIZEOF_CHARFORMAT2W;

function readFormat(emu: Emulator, state: RichState, at: number): number {
  const { memory } = emu;
  [CFM_ALL, state.effects, state.height, 0, state.color].forEach((value, i) => memory.writeU32(at + 4 + i * 4, value >>> 0));
  memory.writeU8(at + 24, state.charset);
  memory.writeU8(at + 25, 0);
  if (isWideFormat(memory.readU32(at))) memory.writeUTF16String(at + 26, state.face.slice(0, FACE_LENGTH - 1)); else memory.writeAnsi(at + 26, state.face, FACE_LENGTH);
  return CFM_ALL;
}

function writeFormat(emu: Emulator, wnd: WindowInfo, state: RichState, at: number): number {
  const { memory } = emu, mask = memory.readU32(at + 4), effects = memory.readU32(at + 8);
  state.effects = ((state.effects & ~mask) | (effects & mask)) >>> 0;
  if (mask & CFM_SIZE) state.height = memory.readI32(at + 12);
  if (mask & CFM_COLOR) state.color = memory.readU32(at + 20);
  if (mask & CFM_CHARSET) state.charset = memory.readU8(at + 24);
  if (mask & CFM_FACE) state.face = isWideFormat(memory.readU32(at)) ? memory.readUTF16String(at + 26) : memory.readCString(at + 26);
  const name = emu.allocHeap(FACE_LENGTH * 2), has = (effect: number) => (state.effects & effect ? 1 : 0);
  memory.writeUTF16String(name, state.face.slice(0, FACE_LENGTH - 1));
  wnd.hFont = emu.callApi('GDI32.DLL:CreateFontW', -Math.round(state.height / TWIPS_PER_PIXEL), 0, 0, 0, has(CFE_BOLD) ? FW_BOLD : FW_NORMAL,
    has(CFE_ITALIC), has(CFE_UNDERLINE), has(CFE_STRIKEOUT), state.charset, 0, 0, 0, 0, name);
  wnd.colors = { ...wnd.colors, text: has(CFE_AUTOCOLOR) ? undefined : css(state.color) };
  emu.notifyControlOverlays();
  return 1;
}

/** IRichEditOle of a text without objects */
function oleInterface(emu: Emulator): number {
  const fails = () => E_NOTIMPL, none = () => 0;
  const object: number = createComObject(emu, 'IRichEditOle', OLE_ARGUMENTS.length, {
    ...Object.fromEntries(OLE_ARGUMENTS.map((_, i) => [i, fails])),
    0: () => { emu.memory.writeU32(emu.readArg(2), object); return 0; },
    1: () => 1, 2: () => 1, 4: none, 5: none, 10: none, 15: none, 16: none,
    [OLE_GET_CLIENT_SITE]: () => { emu.memory.writeU32(emu.readArg(1), 0); return E_NOTIMPL; },
  }, Object.fromEntries(OLE_ARGUMENTS.map((count, i) => [i, count])));
  return object;
}
