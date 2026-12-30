import type { Emulator } from '../../emulator';
import { invalidate } from '../../update-area';
import * as LV from '../list-view-constants';
import {
  COLOR_BTNTEXT, WM_DRAWITEM, WM_ERASEBKGND, WM_KEYDOWN, WM_KILLFOCUS, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN,
  WM_MEASUREITEM, WM_MOUSEWHEEL, WM_NOTIFY, WM_PAINT, WM_RBUTTONDOWN, WM_SETFOCUS, WM_SIZE, WM_VSCROLL,
} from '../types';
import type { DCInfo } from '../gdi32/types';
import { clientSize } from './_helpers';
import { BF_MIDDLE, BF_RECT, drawEdge, EDGE_RAISED, sysColorCss } from './draw-edge';
import { setFocus } from './activation';
import { setItemState } from './list-view';
import { sendTo } from './mdi-client';
import { lastPosition, SB_ENDSCROLL, SB_THUMBPOSITION, SB_THUMBTRACK, SB_VERT, scrollBar, showBars } from './scroll-bars';
import type { WindowInfo } from './types';
import { startPaint } from './update-region';

// Lists in report view whose rows the program draws. They are painted like any window; the others are part of the page.

const HEADER_HEIGHT = 18, DEFAULT_ROW_HEIGHT = 17, WHEEL_ROWS = 3;
const ODT_LISTVIEW = 102, ODA_DRAWENTIRE = 1, ODS_SELECTED = 1, ODS_FOCUS = 0x10;
const SIZEOF_MEASUREITEMSTRUCT = 24, MEASURED_HEIGHT = 16, SIZEOF_DRAWITEMSTRUCT = 48;
const SB_LINEUP = 0, SB_LINEDOWN = 1, SB_PAGEUP = 2, SB_PAGEDOWN = 3, SB_TOP = 6, SB_BOTTOM = 7;
const MK_SHIFT = 4, MK_CONTROL = 8;
const VK_RETURN = 0x0D, VK_PRIOR = 0x21, VK_NEXT = 0x22, VK_END = 0x23, VK_HOME = 0x24, VK_UP = 0x26, VK_DOWN = 0x28;
const FONT = '11px "Tahoma", "MS Sans Serif", sans-serif';

/** Tell the parent about something in the list; `fields` follow the header of the structure */
export function notifyListView(emu: Emulator, wnd: WindowInfo, code: number, fields: number[] = []): number {
  const about = emu.allocHeap(LV.SIZEOF_NMLISTVIEW);
  [wnd.hwnd, wnd.controlId ?? 0, code, ...fields].forEach((value, i) => emu.memory.writeU32(about + i * 4, value >>> 0));
  const answer = sendTo(emu, wnd.parent, WM_NOTIFY, wnd.controlId ?? 0, about);
  emu.heapAllocSizes.delete(about);
  return answer;
}

const headerHeight = (wnd: WindowInfo): number => (wnd.style & LV.LVS_NOCOLUMNHEADER ? 0 : HEADER_HEIGHT);

function rowHeight(emu: Emulator, wnd: WindowInfo): number {
  if (!wnd.listRowHeight) {
    wnd.listRowHeight = DEFAULT_ROW_HEIGHT;
    const about = emu.allocHeap(SIZEOF_MEASUREITEMSTRUCT);
    [ODT_LISTVIEW, wnd.controlId ?? 0, 0, clientSize(wnd).cw, DEFAULT_ROW_HEIGHT, 0].forEach((value, i) => emu.memory.writeU32(about + i * 4, value));
    sendTo(emu, wnd.parent, WM_MEASUREITEM, wnd.controlId ?? 0, about);
    wnd.listRowHeight = emu.memory.readU32(about + MEASURED_HEIGHT) || DEFAULT_ROW_HEIGHT;
    emu.heapAllocSizes.delete(about);
  }
  return wnd.listRowHeight;
}

/** Number of rows that fit completely */
export const visibleRows = (emu: Emulator, wnd: WindowInfo): number =>
  Math.max(1, Math.floor((clientSize(wnd).ch - headerHeight(wnd)) / rowHeight(emu, wnd)));

export function listViewRow(emu: Emulator, wnd: WindowInfo, index: number): [number, number, number, number] {
  const height = rowHeight(emu, wnd), top = headerHeight(wnd) + (index - (wnd.listTop ?? 0)) * height;
  return [0, top, wnd.listColumns?.reduce((sum, column) => sum + column.width, 0) || clientSize(wnd).cw, top + height];
}

export function listViewRowAt(emu: Emulator, wnd: WindowInfo, x: number, y: number): number {
  const row = Math.floor((y - headerHeight(wnd)) / rowHeight(emu, wnd)) + (wnd.listTop ?? 0);
  return x >= 0 && y >= headerHeight(wnd) && x < listViewRow(emu, wnd, 0)[2] && row < (wnd.listItems?.length ?? 0) ? row : -1;
}

function scrollTo(emu: Emulator, wnd: WindowInfo, top: number): void {
  const bar = scrollBar(wnd, SB_VERT), to = Math.max(0, Math.min(top, lastPosition(bar)));
  if (to === (wnd.listTop ?? 0) && to === bar.pos) return;
  wnd.listTop = bar.pos = to;
  invalidate(wnd);
  emu.notifyControlOverlays();
}

export function showRow(emu: Emulator, wnd: WindowInfo, index: number): void {
  const top = wnd.listTop ?? 0, rows = visibleRows(emu, wnd);
  scrollTo(emu, wnd, index < top ? index : index >= top + rows ? index - rows + 1 : top);
}

/** The number of rows or the room for them changed */
export function updateRows(emu: Emulator, wnd: WindowInfo): void {
  const count = wnd.listItems?.length ?? 0, page = visibleRows(emu, wnd);
  Object.assign(scrollBar(wnd, SB_VERT), { min: 0, max: Math.max(0, count - 1), page });
  if (showBars(wnd, SB_VERT, count > page)) emu.notifyControlOverlays();
  scrollTo(emu, wnd, wnd.listTop ?? 0);
}

function paint(emu: Emulator, hwnd: number, wnd: WindowInfo, hdc: number): number {
  const dc = emu.getDC(hdc), { cw, ch } = clientSize(wnd), items = wnd.listItems ?? [];
  if (dc) {
    const color = wnd.listBackground ?? 0xFFFFFF;
    dc.ctx.fillStyle = `rgb(${color & 0xFF},${color >> 8 & 0xFF},${color >> 16 & 0xFF})`;
    dc.ctx.fillRect(0, 0, cw, ch);
    if (wnd.hFont) emu.callApi('GDI32.DLL:SelectObject', hdc, wnd.hFont);
    emu.callApi('GDI32.DLL:SetTextColor', hdc, wnd.listTextColor ?? 0);
    emu.callApi('GDI32.DLL:SetBkColor', hdc, color);
    const about = emu.allocHeap(SIZEOF_DRAWITEMSTRUCT), top = wnd.listTop ?? 0;
    const end = Math.min(items.length, top + Math.ceil((ch - headerHeight(wnd)) / rowHeight(emu, wnd)));
    for (let i = top; i < end; i++) {
      const item = items[i], state = item.state ?? 0;
      const look = (state & LV.LVIS_SELECTED ? ODS_SELECTED : 0) | (state & LV.LVIS_FOCUSED && emu.focusedWindow === hwnd ? ODS_FOCUS : 0);
      [ODT_LISTVIEW, wnd.controlId ?? 0, i, ODA_DRAWENTIRE, look, hwnd, hdc, ...listViewRow(emu, wnd, i), item.lParam ?? 0]
        .forEach((value, n) => emu.memory.writeU32(about + n * 4, value >>> 0));
      sendTo(emu, wnd.parent, WM_DRAWITEM, wnd.controlId ?? 0, about);
    }
    emu.heapAllocSizes.delete(about);
    if (headerHeight(wnd)) paintHeader(dc.ctx, wnd, cw);
    emu.syncDCToCanvas(hdc);
  }
  if (hdc) emu.endPaint(hwnd, hdc);
  return 0;
}

function paintHeader(ctx: DCInfo['ctx'], wnd: WindowInfo, width: number): void {
  let left = 0;
  ctx.save();
  Object.assign(ctx, { font: FONT, textAlign: 'left', textBaseline: 'middle' });
  for (const { text, width: own } of [...wnd.listColumns ?? [], { text: '', width }]) {
    drawEdge(ctx, { left, top: 0, right: left + own, bottom: HEADER_HEIGHT }, EDGE_RAISED, BF_RECT | BF_MIDDLE);
    ctx.fillStyle = sysColorCss(COLOR_BTNTEXT);
    ctx.fillText(text, left + 6, HEADER_HEIGHT / 2, Math.max(1, own - 12));
    left += own;
  }
  ctx.restore();
}

/** Select a row the way a click or an arrow key does */
function choose(emu: Emulator, wnd: WindowInfo, index: number, keys: number): void {
  const items = wnd.listItems ?? [], single = !!(wnd.style & LV.LVS_SINGLESEL), both = LV.LVIS_SELECTED | LV.LVIS_FOCUSED;
  const anchor = items.findIndex(item => (item.state ?? 0) & LV.LVIS_FOCUSED);
  const toggle = !single && !!(keys & MK_CONTROL), range = !single && !!(keys & MK_SHIFT) && anchor >= 0 && index >= 0;
  items.forEach((item, i) => {
    if (i === index) return;
    const inRange = range && i >= Math.min(anchor, index) && i <= Math.max(anchor, index);
    const selected = inRange || (toggle && (item.state ?? 0) & LV.LVIS_SELECTED);
    setItemState(emu, wnd, i, selected ? LV.LVIS_SELECTED : 0, both);
  });
  if (items[index]) {
    setItemState(emu, wnd, index, toggle && (items[index].state ?? 0) & LV.LVIS_SELECTED ? LV.LVIS_FOCUSED : both, both);
    showRow(emu, wnd, index);
  }
  invalidate(wnd);
}

const signed = (word: number): number => word << 16 >> 16;

/** What every window gets, for a list with rows drawn by the program; null for messages that mean nothing here */
export function paintedListViewMessage(emu: Emulator, hwnd: number, wnd: WindowInfo, message: number, wParam: number, lParam: number): number | null | undefined {
  const x = signed(lParam), y = lParam >> 16, items = wnd.listItems ?? [];
  switch (message) {
    case WM_ERASEBKGND: return 1;
    case WM_PAINT: return startPaint(emu, hwnd, hdc => paint(emu, hwnd, wnd, hdc));
    case WM_SIZE:
      updateRows(emu, wnd);
      invalidate(wnd);
      return 0;
    case WM_SETFOCUS:
    case WM_KILLFOCUS:
      notifyListView(emu, wnd, message === WM_SETFOCUS ? LV.NM_SETFOCUS : LV.NM_KILLFOCUS);
      invalidate(wnd);
      return 0;
    case WM_LBUTTONDOWN:
    case WM_LBUTTONDBLCLK:
    case WM_RBUTTONDOWN: {
      const row = listViewRowAt(emu, wnd, x, y);
      setFocus(emu, hwnd);
      choose(emu, wnd, row, wParam);
      const code = message === WM_LBUTTONDOWN ? LV.NM_CLICK : message === WM_RBUTTONDOWN ? LV.NM_RCLICK : LV.NM_DBLCLK;
      notifyListView(emu, wnd, code, [row, 0, 0, 0, 0, x, y, 0]);
      return 0;
    }
    case WM_KEYDOWN: {
      notifyListView(emu, wnd, LV.LVN_KEYDOWN, [wParam & 0xFFFF]);
      if (wParam === VK_RETURN) { notifyListView(emu, wnd, LV.NM_RETURN); return 0; }
      const at = items.findIndex(item => (item.state ?? 0) & LV.LVIS_FOCUSED), page = visibleRows(emu, wnd);
      const to = new Map([[VK_UP, at - 1], [VK_DOWN, at + 1], [VK_PRIOR, at - page], [VK_NEXT, at + page], [VK_HOME, 0], [VK_END, items.length]]).get(wParam);
      if (to !== undefined && items.length) choose(emu, wnd, Math.max(0, Math.min(items.length - 1, to)), 0);
      return 0;
    }
    case WM_MOUSEWHEEL:
      scrollTo(emu, wnd, (wnd.listTop ?? 0) - Math.sign(wParam >> 16) * WHEEL_ROWS);
      return 0;
    case WM_VSCROLL: {
      const code = wParam & 0xFFFF, top = wnd.listTop ?? 0, page = visibleRows(emu, wnd);
      if (code === SB_ENDSCROLL) return 0;
      if (code === SB_THUMBPOSITION || code === SB_THUMBTRACK) scrollTo(emu, wnd, wParam >>> 16);
      const to = new Map([[SB_LINEUP, top - 1], [SB_LINEDOWN, top + 1], [SB_PAGEUP, top - page], [SB_PAGEDOWN, top + page], [SB_TOP, 0], [SB_BOTTOM, items.length]]).get(code);
      if (to !== undefined) scrollTo(emu, wnd, to);
      return 0;
    }
    default: return null;
  }
}
