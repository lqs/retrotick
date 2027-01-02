import type { Emulator } from '../../emulator';
import { encodeMBCS } from '../../memory';
import { invalidate } from '../../update-area';
import * as LV from '../list-view-constants';
import { WM_NOTIFY } from '../types';
import { notifyListView, paintedListViewMessage, listViewRow, listViewRowAt, showRow, updateRows, visibleRows } from './list-view-rows';
import { sendTo } from './mdi-client';
import { isPaintedListView } from './scroll-bars';
import type { ListViewItem, WindowInfo } from './types';

/** Offsets in LVITEM, LVCOLUMN and LVFINDINFO */
const ITEM_INDEX = 4, ITEM_PART = 8, ITEM_STATE = 12, ITEM_STATE_MASK = 16, ITEM_TEXT = 20, ITEM_TEXT_MAX = 24, ITEM_IMAGE = 28, ITEM_PARAM = 32;
const COLUMN_FORMAT = 4, COLUMN_WIDTH = 8, COLUMN_TEXT = 12, COLUMN_TEXT_MAX = 16;
const FIND_TEXT = 4, FIND_PARAM = 8, HIT_FLAGS = 8, HIT_ITEM = 12;
const TEXT_BUFFER = 512, DEFAULT_COLUMN_WIDTH = 10, GETDISPINFO_CHARS = 256;
const CLR_NONE = 0xFFFFFFFF, BLACK = 0, WHITE = 0xFFFFFF;

const textOf = (item: ListViewItem, part: number): string => (part ? item.subItems?.[part - 1] : item.text) ?? '';

/** A text from the program, or the wish to be asked for it */
function giveText(item: ListViewItem, part: number, text: string | null): void {
  const given = item.given ??= new Set();
  if (text === null) { given.delete(part); item.asked = false; } else { given.add(part); setText(item, part, text); }
}

/** A list is painted: ask for the texts that are still unknown */
export function fetchNewTexts(emu: Emulator, wnd: WindowInfo): void {
  if (!wnd.listItems || isPaintedListView(wnd)) return;
  const before = wnd.listItems.filter(item => !item.asked);
  for (const item of before) {
    const index = wnd.listItems.indexOf(item);
    if (index >= 0) fetchTexts(emu, wnd.hwnd, wnd, index, 0);
  }
  if (before.length) emu.notifyControlOverlays();
}

function setText(item: ListViewItem, part: number, text: string): void {
  if (part) (item.subItems ??= [])[part - 1] = text; else item.text = text;
}

/** Ask the parent for texts that it did not give to the list */
function fetchTexts(emu: Emulator, hwnd: number, wnd: WindowInfo, index: number, firstPart: number): void {
  const { memory } = emu, item = wnd.listItems![index], wide = wnd.listWide !== false;
  // Kept, as programs may refresh the list with every tick of a timer
  const about = wnd._redrawNm ??= emu.allocHeap(LV.SIZEOF_NMHDR + LV.SIZEOF_LVITEM), buffer = wnd._redrawTextBuf ??= emu.allocHeap(TEXT_BUFFER);
  const at = about + LV.SIZEOF_NMHDR;
  item.asked = true;
  for (let part = firstPart; part < Math.max(1, wnd.listColumns!.length); part++) {
    if (item.given?.has(part)) continue;
    [hwnd, wnd.controlId ?? 0, wide ? LV.LVN_GETDISPINFOW : LV.LVN_GETDISPINFOA,
      LV.LVIF_TEXT, index, part, 0, 0, buffer, GETDISPINFO_CHARS, 0, item.lParam ?? 0]
      .forEach((value, i) => memory.writeU32(about + i * 4, value >>> 0));
    memory.writeU16(buffer, 0);
    sendTo(emu, wnd.parent, WM_NOTIFY, wnd.controlId ?? 0, about);
    const text = memory.readU32(at + ITEM_TEXT); // the answer may be a string elsewhere
    if (!wnd.listItems![index]) return;
    setText(item, part, !text ? '' : wide ? memory.readUTF16String(text) : memory.readCString(text));
  }
}

export function setItemState(emu: Emulator, wnd: WindowInfo, index: number, state: number, mask: number): boolean {
  const item = wnd.listItems?.[index];
  if (!item) return false;
  const before = item.state ?? 0, after = (before & ~mask) | (state & mask);
  if (before === after) return true;
  const change = [index, 0, after, before, LV.LVIF_STATE, 0, 0, item.lParam ?? 0];
  if (notifyListView(emu, wnd, LV.LVN_ITEMCHANGING, change)) return false;
  item.state = after;
  notifyListView(emu, wnd, LV.LVN_ITEMCHANGED, change);
  return true;
}

function sortItems(emu: Emulator, wnd: WindowInfo, param: number, compare: number): void {
  const order = new Map(wnd.listItems!.map((item, i) => [item, i]));
  wnd.listItems!.sort((a, b) => emu.callCallback(compare, [a.lParam ?? 0, b.lParam ?? 0, param])! | 0 || order.get(a)! - order.get(b)!);
}

/** Messages to a list view; null for those of every window */
export function listViewMessage(
  emu: Emulator, hwnd: number, wnd: WindowInfo, message: number, wParam: number, lParam: number, wide: boolean,
): number | null | undefined {
  const { memory } = emu, columns = wnd.listColumns ??= [], items = wnd.listItems ??= [];
  const index = wParam | 0, painted = isPaintedListView(wnd);
  if (message < LV.LVM_FIRST || message > LV.LVM_LAST) return painted ? paintedListViewMessage(emu, hwnd, wnd, message, wParam, lParam) : null;

  const field = (offset: number) => memory.readU32(lParam + offset);
  const wideText = wide || [LV.LVM_INSERTITEMW, LV.LVM_SETITEMW, LV.LVM_GETITEMW, LV.LVM_INSERTCOLUMNW, LV.LVM_SETCOLUMNW, LV.LVM_GETCOLUMNW,
    LV.LVM_GETITEMTEXTW, LV.LVM_SETITEMTEXTW, LV.LVM_FINDITEMW].includes(message);
  const read = (address: number) => (!address ? '' : wideText ? memory.readUTF16String(address) : memory.readCString(address));
  const write = (address: number, size: number, text: string): number => {
    if (!address || size <= 0) return 0;
    if (wideText) { memory.writeUTF16String(address, text.slice(0, size - 1)); return Math.min(text.length, size - 1); }
    const bytes = encodeMBCS(text).slice(0, size - 1);
    [...bytes, 0].forEach((byte, i) => memory.writeU8(address + i, byte));
    return bytes.length;
  };
  const refresh = () => { if (painted) updateRows(emu, wnd); invalidate(wnd); };

  switch (message) {
    case LV.LVM_INSERTCOLUMNA:
    case LV.LVM_INSERTCOLUMNW: {
      const mask = field(0), at = Math.max(0, Math.min(index, columns.length));
      columns.splice(at, 0, {
        text: mask & LV.LVCF_TEXT ? read(field(COLUMN_TEXT)) : '',
        width: mask & LV.LVCF_WIDTH ? field(COLUMN_WIDTH) : DEFAULT_COLUMN_WIDTH,
        fmt: mask & LV.LVCF_FMT ? field(COLUMN_FORMAT) : 0,
      });
      refresh();
      return at;
    }
    case LV.LVM_SETCOLUMNA:
    case LV.LVM_SETCOLUMNW: {
      const column = columns[index], mask = field(0);
      if (!column) return 0;
      if (mask & LV.LVCF_TEXT) column.text = read(field(COLUMN_TEXT));
      if (mask & LV.LVCF_WIDTH) column.width = field(COLUMN_WIDTH);
      if (mask & LV.LVCF_FMT) column.fmt = field(COLUMN_FORMAT);
      refresh();
      return 1;
    }
    case LV.LVM_GETCOLUMNA:
    case LV.LVM_GETCOLUMNW: {
      const column = columns[index], mask = field(0);
      if (!column) return 0;
      if (mask & LV.LVCF_FMT) memory.writeU32(lParam + COLUMN_FORMAT, column.fmt);
      if (mask & LV.LVCF_WIDTH) memory.writeU32(lParam + COLUMN_WIDTH, column.width);
      if (mask & LV.LVCF_TEXT) write(field(COLUMN_TEXT), field(COLUMN_TEXT_MAX), column.text);
      return 1;
    }
    case LV.LVM_DELETECOLUMN: {
      if (!columns[index]) return 0;
      columns.splice(index, 1);
      refresh();
      return 1;
    }
    case LV.LVM_GETCOLUMNWIDTH: return columns[index]?.width ?? 0;
    case LV.LVM_SETCOLUMNWIDTH: {
      const width = lParam << 16 >> 16;
      if (!columns[index]) return 0;
      if (width >= 0) columns[index].width = width; // negative ones ask for a width that fits the text
      refresh();
      return 1;
    }
    case LV.LVM_INSERTITEMA:
    case LV.LVM_INSERTITEMW: {
      const mask = field(0), text = field(ITEM_TEXT), at = Math.max(0, Math.min(field(ITEM_INDEX) | 0, items.length));
      wnd.listWide = wideText;
      const callback = !!(mask & LV.LVIF_TEXT) && text === LV.LPSTR_TEXTCALLBACK;
      const item: ListViewItem = { text: '' };
      giveText(item, 0, callback ? null : mask & LV.LVIF_TEXT ? read(text) : '');
      if (mask & LV.LVIF_PARAM) item.lParam = field(ITEM_PARAM);
      if (mask & LV.LVIF_IMAGE) item.imageIndex = field(ITEM_IMAGE) | 0;
      if (mask & LV.LVIF_STATE) item.state = field(ITEM_STATE) & field(ITEM_STATE_MASK);
      items.splice(at, 0, item);
      if (callback && !painted) fetchTexts(emu, hwnd, wnd, at, 0);
      refresh();
      return at;
    }
    case LV.LVM_SETITEMTEXTA:
    case LV.LVM_SETITEMTEXTW:
    case LV.LVM_SETITEMA:
    case LV.LVM_SETITEMW: {
      const textOnly = message === LV.LVM_SETITEMTEXTA || message === LV.LVM_SETITEMTEXTW;
      const mask = textOnly ? LV.LVIF_TEXT : field(0), at = textOnly ? index : field(ITEM_INDEX), item = items[at], part = field(ITEM_PART);
      if (!item) return 0;
      if (mask & LV.LVIF_TEXT) {
        const text = field(ITEM_TEXT);
        giveText(item, part, text === LV.LPSTR_TEXTCALLBACK ? null : read(text));
      }
      if (mask & LV.LVIF_PARAM && !part) item.lParam = field(ITEM_PARAM);
      if (mask & LV.LVIF_IMAGE && !part) item.imageIndex = field(ITEM_IMAGE) | 0;
      if (mask & LV.LVIF_STATE && !part) setItemState(emu, wnd, at, field(ITEM_STATE), field(ITEM_STATE_MASK));
      refresh();
      return 1;
    }
    case LV.LVM_GETITEMTEXTA:
    case LV.LVM_GETITEMTEXTW:
      return items[index] ? write(field(ITEM_TEXT), field(ITEM_TEXT_MAX), textOf(items[index], field(ITEM_PART))) : 0;
    case LV.LVM_GETITEMA:
    case LV.LVM_GETITEMW: {
      const mask = field(0), item = items[field(ITEM_INDEX)];
      if (!item) return 0;
      if (mask & LV.LVIF_TEXT) write(field(ITEM_TEXT), field(ITEM_TEXT_MAX), textOf(item, field(ITEM_PART)));
      if (mask & LV.LVIF_PARAM) memory.writeU32(lParam + ITEM_PARAM, item.lParam ?? 0);
      if (mask & LV.LVIF_IMAGE) memory.writeU32(lParam + ITEM_IMAGE, (item.imageIndex ?? 0) >>> 0);
      if (mask & LV.LVIF_STATE) memory.writeU32(lParam + ITEM_STATE, (item.state ?? 0) & field(ITEM_STATE_MASK));
      return 1;
    }
    case LV.LVM_DELETEITEM: {
      const item = items[index];
      if (!item) return 0;
      notifyListView(emu, wnd, LV.LVN_DELETEITEM, [index, 0, 0, 0, 0, 0, 0, item.lParam ?? 0]);
      items.splice(index, 1);
      refresh();
      return 1;
    }
    case LV.LVM_DELETEALLITEMS: {
      if (items.length && !notifyListView(emu, wnd, LV.LVN_DELETEALLITEMS, [-1])) {
        items.forEach((item, i) => notifyListView(emu, wnd, LV.LVN_DELETEITEM, [i, 0, 0, 0, 0, 0, 0, item.lParam ?? 0]));
      }
      wnd.listItems = [];
      wnd.listTop = 0;
      refresh();
      return 1;
    }
    case LV.LVM_GETITEMCOUNT: return items.length;
    case LV.LVM_SETITEMCOUNT: {
      // For lists that keep their items this only announces how many there will be
      if (!(wnd.style & LV.LVS_OWNERDATA)) return 1;
      items.length = Math.min(items.length, Math.max(0, index));
      while (items.length < index) items.push({ text: '' });
      if (!painted) items.forEach((_, i) => fetchTexts(emu, hwnd, wnd, i, 0));
      refresh();
      return 1;
    }
    case LV.LVM_GETSELECTEDCOUNT: return items.filter(item => (item.state ?? 0) & LV.LVIS_SELECTED).length;
    case LV.LVM_SORTITEMS:
      sortItems(emu, wnd, wParam, lParam);
      refresh();
      emu.notifyControlOverlays();
      return 1;
    case LV.LVM_GETNEXTITEM: {
      const wanted = (lParam & LV.LVNI_SELECTED ? LV.LVIS_SELECTED : 0) | (lParam & LV.LVNI_FOCUSED ? LV.LVIS_FOCUSED : 0);
      for (let i = index + 1; i < items.length; i++) if (((items[i].state ?? 0) & wanted) === wanted) return i;
      return -1;
    }
    case LV.LVM_GETITEMSTATE: return (items[index]?.state ?? 0) & lParam;
    case LV.LVM_SETITEMSTATE: {
      const state = field(ITEM_STATE), mask = field(ITEM_STATE_MASK);
      const done = index === -1 ? items.map((_, i) => setItemState(emu, wnd, i, state, mask)).every(Boolean) : setItemState(emu, wnd, index, state, mask);
      refresh();
      return done ? 1 : 0;
    }
    case LV.LVM_FINDITEMA:
    case LV.LVM_FINDITEMW: {
      const flags = field(0), param = field(FIND_PARAM), start = index + 1;
      const text = flags & (LV.LVFI_STRING | LV.LVFI_PARTIAL) ? read(field(FIND_TEXT)).toLowerCase() : '';
      const matches = (item: ListViewItem) => (flags & LV.LVFI_PARAM ? item.lParam === param
        : flags & LV.LVFI_PARTIAL ? item.text.toLowerCase().startsWith(text) : item.text.toLowerCase() === text);
      const after = items.findIndex((item, i) => i >= start && matches(item));
      return after >= 0 || !(flags & LV.LVFI_WRAP) ? after : items.findIndex(matches);
    }
    case LV.LVM_GETITEMRECT: {
      if (!items[index]) return 0;
      const [left, top, right, bottom] = listViewRow(emu, wnd, index);
      [left, top, right, bottom].forEach((edge, i) => memory.writeI32(lParam + i * 4, edge));
      return 1;
    }
    case LV.LVM_HITTEST: {
      const row = listViewRowAt(emu, wnd, memory.readI32(lParam), memory.readI32(lParam + 4));
      memory.writeU32(lParam + HIT_FLAGS, row < 0 ? LV.LVHT_NOWHERE : LV.LVHT_ONITEMLABEL);
      memory.writeI32(lParam + HIT_ITEM, row);
      return row;
    }
    case LV.LVM_ENSUREVISIBLE:
      if (painted) showRow(emu, wnd, index);
      return 1;
    case LV.LVM_GETTOPINDEX: return wnd.listTop ?? 0;
    case LV.LVM_GETCOUNTPERPAGE: return visibleRows(emu, wnd);
    case LV.LVM_UPDATE:
    case LV.LVM_REDRAWITEMS:
      if (painted) invalidate(wnd);
      else for (let i = Math.max(0, index), last = message === LV.LVM_UPDATE ? index : lParam; i <= last && i < items.length; i++) fetchTexts(emu, hwnd, wnd, i, 0);
      emu.notifyControlOverlays();
      return 1;
    case LV.LVM_SETIMAGELIST: {
      const before = wnd.listImages?.[wParam] ?? 0;
      (wnd.listImages ??= [])[wParam] = lParam;
      return before;
    }
    case LV.LVM_GETIMAGELIST: return wnd.listImages?.[wParam] ?? 0;
    case LV.LVM_GETBKCOLOR: return wnd.listBackground ?? WHITE;
    case LV.LVM_SETBKCOLOR:
      wnd.listBackground = lParam === CLR_NONE ? undefined : lParam;
      refresh();
      return 1;
    case LV.LVM_GETTEXTCOLOR: return wnd.listTextColor ?? BLACK;
    case LV.LVM_SETTEXTCOLOR: wnd.listTextColor = lParam; return 1;
    case LV.LVM_GETTEXTBKCOLOR: return wnd.listTextBackground ?? WHITE;
    case LV.LVM_SETTEXTBKCOLOR: wnd.listTextBackground = lParam; return 1;
    default: return 0;
  }
}
