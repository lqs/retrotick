import type { Emulator } from '../../emulator';
import { encodeMBCS } from '../../memory';
import { invalidate } from '../../update-area';
import { addBitmap, createImageList, drawPicture, imageList } from '../image-list';
import * as TB from '../toolbar-constants';
import {
  COLOR_BTNFACE, COLOR_BTNHIGHLIGHT, COLOR_BTNSHADOW, COLOR_BTNTEXT, SYS_COLORS, WM_COMMAND, WM_CREATE, WM_ERASEBKGND,
  WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_NOTIFY, WM_PAINT, WM_SIZE,
} from '../types';
import type { IconImage } from '../../../pe/decode-icon';
import type { BitmapInfo } from '../gdi32/types';
import { clientSize } from './_helpers';
import { BDR_RAISEDINNER, BDR_SUNKENOUTER, BF_MIDDLE, BF_RECT, drawEdge, EDGE_RAISED, EDGE_SUNKEN, sysColorCss } from './draw-edge';
import { sendTo } from './mdi-client';
import type { WindowInfo } from './types';
import { startPaint } from './update-region';

export interface ToolbarButton { picture: number; command: number; state: number; style: number; data: number; text: string; string: number }
export interface ToolbarState {
  buttons: ToolbarButton[];
  images: number;
  strings: string[];
  buttonWidth: number;
  buttonHeight: number;
  bitmapWidth: number;
  bitmapHeight: number;
  structSize: number;
  /** The button that the mouse holds down */
  held: number;
  tooltips?: number;
  /** The window that hears of the buttons: the first parent, unless TB_SETPARENT names another */
  notified: number;
}

const HINST_COMMCTRL = 0xFFFFFFFF, IMAGE_BITMAP = 0;
const MARGIN_X = 7, MARGIN_Y = 6, TOP = 2, SEPARATOR = 8, TEXT_HEIGHT = 13, TEXT_MARGIN = 8, DEFAULT_PICTURE = 16;
const FONT = '11px "Tahoma", "MS Sans Serif", sans-serif';
const SIZEOF_NMTOOLBAR = 44, NO_STRING = -1, FACE_IN_BITMAPS = 0xC0C0C0;
type Box = [number, number, number, number];

export const toolbarState = (wnd: WindowInfo): ToolbarState => wnd.toolbar ??= {
  notified: wnd.parent, buttons: [], images: 0, strings: [], buttonWidth: DEFAULT_PICTURE + MARGIN_X, buttonHeight: DEFAULT_PICTURE + MARGIN_Y,
  bitmapWidth: DEFAULT_PICTURE, bitmapHeight: DEFAULT_PICTURE, structSize: TB.SIZEOF_TBBUTTON, held: -1,
};

export const isToolbar = (wnd: WindowInfo): boolean => /^toolbarwindow32$/i.test(wnd.classInfo.baseClassName ?? wnd.classInfo.className);

const isSeparator = (button: ToolbarButton): boolean => !!(button.style & TB.TBSTYLE_SEP);

const textWidth = (text: string): number => {
  const ctx = new OffscreenCanvas(1, 1).getContext('2d')!;
  ctx.font = FONT;
  return Math.ceil(ctx.measureText(text).width);
};

function layout(wnd: WindowInfo): { boxes: Box[]; height: number; rows: number } {
  const bar = toolbarState(wnd), beside = !!(wnd.style & TB.TBSTYLE_LIST), texts = bar.buttons.some(button => button.text);
  const height = Math.max(bar.buttonHeight, bar.bitmapHeight + MARGIN_Y + (texts && !beside ? TEXT_HEIGHT : 0));
  let x = 0, y = wnd.style & TB.CCS_NODIVIDER ? 0 : TOP, rows = 1;
  const boxes = bar.buttons.map((button): Box => {
    if (button.state & TB.TBSTATE_HIDDEN) return [x, y, x, y];
    const text = button.text ? textWidth(button.text) + TEXT_MARGIN : 0;
    const width = isSeparator(button) ? button.picture > 0 ? button.picture : SEPARATOR
      : beside ? bar.bitmapWidth + MARGIN_X + text : Math.max(bar.buttonWidth, bar.bitmapWidth + MARGIN_X, text);
    const box: Box = [x, y, x + width, y + height];
    x += width;
    if (button.state & TB.TBSTATE_WRAP) { x = 0; y += height; rows++; }
    return box;
  });
  return { boxes, height: y + height + TOP, rows };
}

/** Toolbars place themselves at the top of their parent */
export function placeToolbar(emu: Emulator, wnd: WindowInfo): void {
  const parent = emu.handles.get<WindowInfo>(wnd.parent);
  if (parent && !(wnd.style & TB.CCS_NORESIZE)) {
    wnd.height = layout(wnd).height;
    if (!(wnd.style & TB.CCS_NOPARENTALIGN)) Object.assign(wnd, { x: 0, y: 0, width: clientSize(parent).cw });
  }
  invalidate(wnd);
}

/** Take pictures from a bitmap of the program; returns the number of the first */
export function addToolbarBitmap(emu: Emulator, wnd: WindowInfo, instance: number, id: number): number {
  const bar = toolbarState(wnd);
  bar.images ||= createImageList(emu, bar.bitmapWidth, bar.bitmapHeight);
  const list = imageList(emu, bar.images);
  if (!list || instance === HINST_COMMCTRL) return 0; // the pictures that come with Windows
  const handle = instance ? emu.callApi('USER32.DLL:LoadImageA', instance, id, IMAGE_BITMAP, 0, 0, 0) : id;
  if (!emu.handles.get<BitmapInfo>(handle)?.ctx) return -1;
  return addBitmap(emu, list, handle, 0, instance ? FACE_IN_BITMAPS : SYS_COLORS[COLOR_BTNFACE]);
}

export function readToolbarButtons(emu: Emulator, wnd: WindowInfo, address: number, count: number, wide: boolean): ToolbarButton[] {
  const { memory } = emu, { structSize, strings } = toolbarState(wnd);
  return Array.from({ length: count }, (_, i) => {
    const at = address + i * structSize, string = structSize >= TB.SIZEOF_TBBUTTON ? memory.readI32(at + 16) : NO_STRING;
    const own = string >>> 0 >= 0x10000 && string !== NO_STRING;
    return {
      picture: memory.readI32(at), command: memory.readU32(at + 4), state: memory.readU8(at + 8), style: memory.readU8(at + 9),
      data: structSize >= 16 ? memory.readU32(at + 12) : 0, string,
      text: own ? wide ? memory.readUTF16String(string >>> 0) : memory.readCString(string >>> 0) : strings[string] ?? '',
    };
  });
}

/** What is left of a picture on a button that cannot be used: its dark parts, engraved */
function engraved(picture: IconImage, color: number): IconImage {
  const pixels = picture.pixels.slice();
  for (let i = 0; i < pixels.length; i += 4) {
    const dark = pixels[i + 3] && pixels[i] + pixels[i + 1] + pixels[i + 2] < 3 * 0xC0;
    pixels.set([color & 0xFF, color >> 8 & 0xFF, color >> 16 & 0xFF, dark ? 255 : 0], i);
  }
  return { ...picture, pixels };
}

function paint(emu: Emulator, hwnd: number, wnd: WindowInfo, hdc: number): number {
  const dc = emu.getDC(hdc), bar = toolbarState(wnd), pictures = imageList(emu, bar.images)?.pictures ?? [];
  if (dc) {
    const { ctx } = dc, { boxes } = layout(wnd), beside = !!(wnd.style & TB.TBSTYLE_LIST), flat = !!(wnd.style & TB.TBSTYLE_FLAT);
    ctx.fillStyle = sysColorCss(COLOR_BTNFACE);
    ctx.fillRect(0, 0, wnd.width, wnd.height);
    ctx.save();
    Object.assign(ctx, { font: FONT, textAlign: 'left', textBaseline: 'top' });
    bar.buttons.forEach((button, i) => {
      const [left, top, right, bottom] = boxes[i], { state } = button;
      if (state & TB.TBSTATE_HIDDEN || left === right) return;
      if (isSeparator(button)) {
        const middle = (left + right) >> 1;
        if (flat) drawEdge(ctx, { left: middle - 1, top, right: middle + 1, bottom }, BDR_SUNKENOUTER, BF_RECT);
        return;
      }
      const checked = !!(state & TB.TBSTATE_CHECKED), down = checked || !!(state & TB.TBSTATE_PRESSED);
      if (down || !flat) drawEdge(ctx, { left, top, right, bottom }, down ? flat ? BDR_SUNKENOUTER : EDGE_SUNKEN : EDGE_RAISED, BF_RECT | BF_MIDDLE);
      if (checked && !(state & TB.TBSTATE_PRESSED)) {
        ctx.fillStyle = sysColorCss(COLOR_BTNHIGHLIGHT);
        for (let y = top + 2; y < bottom - 2; y++) for (let x = left + 2 + (y & 1); x < right - 2; x += 2) ctx.fillRect(x, y, 1, 1);
      }
      const shift = down ? 1 : 0, room = beside ? bar.bitmapWidth + MARGIN_X : right - left;
      const px = left + ((room - bar.bitmapWidth) >> 1) + shift, picture = pictures[button.picture];
      const py = top + ((button.text && !beside ? bar.bitmapHeight + MARGIN_Y : bottom - top) - bar.bitmapHeight >> 1) + shift;
      const tx = beside ? left + room + shift : left + ((right - left - textWidth(button.text)) >> 1) + shift;
      const ty = beside ? top + ((bottom - top - TEXT_HEIGHT) >> 1) + shift : py + bar.bitmapHeight + 1;
      const usable = !!(state & TB.TBSTATE_ENABLED);
      const looks: [number, number][] = usable ? [[0, COLOR_BTNTEXT]] : [[1, COLOR_BTNHIGHLIGHT], [0, COLOR_BTNSHADOW]];
      for (const [offset, color] of looks) {
        if (picture) drawPicture(ctx, usable ? picture : engraved(picture, SYS_COLORS[color]), px + offset, py + offset);
        ctx.fillStyle = sysColorCss(color);
        if (button.text) ctx.fillText(button.text, tx + offset, ty + offset);
      }
      if (!down && flat && bar.held === i) drawEdge(ctx, { left, top, right, bottom }, BDR_RAISEDINNER, BF_RECT);
    });
    ctx.restore();
    emu.syncDCToCanvas(hdc);
  }
  if (hdc) emu.endPaint(hwnd, hdc);
  return 0;
}

const buttonAt = (wnd: WindowInfo, x: number, y: number): number =>
  layout(wnd).boxes.findIndex(([left, top, right, bottom]) => x >= left && x < right && y >= top && y < bottom);

/** Check a button; the others of its group come up */
function check(bar: ToolbarState, index: number, on: boolean): void {
  const button = bar.buttons[index], set = (to: ToolbarButton, value: boolean) => { to.state = value ? to.state | TB.TBSTATE_CHECKED : to.state & ~TB.TBSTATE_CHECKED; };
  if (on && button.style & TB.TBSTYLE_GROUP) {
    for (const step of [-1, 1]) for (let i = index + step; bar.buttons[i] && bar.buttons[i].style & TB.TBSTYLE_GROUP; i += step) set(bar.buttons[i], false);
  }
  set(button, on);
}

function mouse(emu: Emulator, hwnd: number, wnd: WindowInfo, message: number, x: number, y: number): number | undefined {
  const bar = toolbarState(wnd), at = buttonAt(wnd, x, y), button = bar.buttons[at];
  if (message === WM_LBUTTONDOWN || message === WM_LBUTTONDBLCLK) {
    if (!button || isSeparator(button) || !(button.state & TB.TBSTATE_ENABLED)) return 0;
    if (button.style & TB.TBSTYLE_DROPDOWN) {
      const about = emu.allocHeap(SIZEOF_NMTOOLBAR);
      [hwnd, wnd.controlId ?? 0, TB.TBN_DROPDOWN, button.command].forEach((value, i) => emu.memory.writeU32(about + i * 4, value >>> 0));
      return emu.tailCallWndProc(emu.handles.get<WindowInfo>(bar.notified)?.wndProc ?? 0, bar.notified, WM_NOTIFY, wnd.controlId ?? 0, about, () => 0);
    }
    bar.held = at;
    button.state |= TB.TBSTATE_PRESSED;
    emu.capturedWindow = hwnd;
    invalidate(wnd);
    return 0;
  }
  const held = bar.buttons[bar.held];
  if (!held) return 0;
  if (message === WM_MOUSEMOVE) {
    const state = at === bar.held ? held.state | TB.TBSTATE_PRESSED : held.state & ~TB.TBSTATE_PRESSED;
    if (state !== held.state) { held.state = state; invalidate(wnd); }
    return 0;
  }
  const inside = at === bar.held;
  if (emu.capturedWindow === hwnd) emu.capturedWindow = 0;
  held.state &= ~TB.TBSTATE_PRESSED;
  bar.held = -1;
  invalidate(wnd);
  if (!inside) return 0;
  if (held.style & TB.TBSTYLE_CHECK && !(held.style & TB.TBSTYLE_GROUP && held.state & TB.TBSTATE_CHECKED)) check(bar, at, !(held.state & TB.TBSTATE_CHECKED));
  return emu.tailCallWndProc(emu.handles.get<WindowInfo>(bar.notified)?.wndProc ?? 0, bar.notified, WM_COMMAND, held.command & 0xFFFF, hwnd, () => 0);
}

const STATE_OF = new Map([
  [TB.TB_ENABLEBUTTON, TB.TBSTATE_ENABLED], [TB.TB_PRESSBUTTON, TB.TBSTATE_PRESSED], [TB.TB_HIDEBUTTON, TB.TBSTATE_HIDDEN],
  [TB.TB_INDETERMINATE, TB.TBSTATE_INDETERMINATE], [TB.TB_ISBUTTONENABLED, TB.TBSTATE_ENABLED], [TB.TB_ISBUTTONCHECKED, TB.TBSTATE_CHECKED],
  [TB.TB_ISBUTTONPRESSED, TB.TBSTATE_PRESSED], [TB.TB_ISBUTTONHIDDEN, TB.TBSTATE_HIDDEN], [TB.TB_ISBUTTONINDETERMINATE, TB.TBSTATE_INDETERMINATE],
]);

/** Messages to a toolbar; null for those of every window */
export function toolbarMessage(
  emu: Emulator, hwnd: number, wnd: WindowInfo, message: number, wParam: number, lParam: number, wide: boolean,
): number | null | undefined {
  const { memory } = emu, bar = toolbarState(wnd), low = lParam & 0xFFFF, high = lParam >>> 16;
  const at = bar.buttons.findIndex(button => button.command === wParam && !isSeparator(button)), named = bar.buttons[at];
  const changed = (answer = 1): number => { invalidate(wnd); return answer; };
  const writeBox = (box: Box | undefined): number => {
    box?.forEach((edge, i) => memory.writeI32(lParam + i * 4, edge));
    return box ? 1 : 0;
  };
  switch (message) {
    case WM_CREATE: return 0;
    case WM_ERASEBKGND: return 1;
    case WM_PAINT: return startPaint(emu, hwnd, hdc => paint(emu, hwnd, wnd, hdc));
    case WM_LBUTTONDOWN: case WM_LBUTTONDBLCLK: case WM_LBUTTONUP: case WM_MOUSEMOVE:
      return mouse(emu, hwnd, wnd, message, lParam << 16 >> 16, lParam >> 16);
    case WM_SIZE:
    case TB.TB_AUTOSIZE: placeToolbar(emu, wnd); return 0;
    case TB.TB_BUTTONSTRUCTSIZE: bar.structSize = wParam || TB.SIZEOF_TBBUTTON; return 0;
    case TB.TB_ADDBUTTONSA: case TB.TB_ADDBUTTONSW:
      bar.buttons.push(...readToolbarButtons(emu, wnd, lParam, wParam, message === TB.TB_ADDBUTTONSW));
      return changed();
    case TB.TB_INSERTBUTTONA: case TB.TB_INSERTBUTTONW:
      bar.buttons.splice(Math.min(wParam, bar.buttons.length), 0, ...readToolbarButtons(emu, wnd, lParam, 1, message === TB.TB_INSERTBUTTONW));
      return changed();
    case TB.TB_DELETEBUTTON: return bar.buttons.splice(wParam, 1).length ? changed() : 0;
    case TB.TB_BUTTONCOUNT: return bar.buttons.length;
    case TB.TB_COMMANDTOINDEX: return at;
    case TB.TB_GETBUTTON: {
      const button = bar.buttons[wParam];
      if (!button || !lParam) return 0;
      memory.writeI32(lParam, button.picture);
      memory.writeU32(lParam + 4, button.command);
      memory.writeU32(lParam + 8, button.state | button.style << 8);
      if (bar.structSize >= TB.SIZEOF_TBBUTTON) {
        memory.writeU32(lParam + 12, button.data);
        memory.writeI32(lParam + 16, button.string);
      }
      return 1;
    }
    case TB.TB_ENABLEBUTTON: case TB.TB_PRESSBUTTON: case TB.TB_HIDEBUTTON: case TB.TB_INDETERMINATE: {
      const bit = STATE_OF.get(message)!;
      if (!named) return 0;
      named.state = low ? named.state | bit : named.state & ~bit;
      return changed();
    }
    case TB.TB_CHECKBUTTON:
      if (!named) return 0;
      check(bar, at, !!low);
      return changed();
    case TB.TB_ISBUTTONENABLED: case TB.TB_ISBUTTONCHECKED: case TB.TB_ISBUTTONPRESSED: case TB.TB_ISBUTTONHIDDEN: case TB.TB_ISBUTTONINDETERMINATE:
      return !named ? -1 : named.state & STATE_OF.get(message)! ? 1 : 0;
    case TB.TB_GETSTATE: return named?.state ?? -1;
    case TB.TB_SETSTATE:
      if (!named) return 0;
      named.state = low & 0xFF;
      return changed();
    case TB.TB_SETCMDID:
      if (!bar.buttons[wParam]) return 0;
      bar.buttons[wParam].command = lParam;
      return 1;
    case TB.TB_CHANGEBITMAP:
      if (!named) return 0;
      named.picture = low;
      return changed();
    case TB.TB_GETBITMAP: return named?.picture ?? 0;
    case TB.TB_ADDBITMAP: return changed(addToolbarBitmap(emu, wnd, memory.readU32(lParam), memory.readU32(lParam + 4)));
    case TB.TB_SETIMAGELIST: {
      const before = bar.images, list = imageList(emu, lParam);
      bar.images = lParam;
      if (list) Object.assign(bar, { bitmapWidth: list.cx, bitmapHeight: list.cy });
      return changed(before);
    }
    case TB.TB_GETIMAGELIST: return bar.images;
    case TB.TB_SETBITMAPSIZE:
      Object.assign(bar, { bitmapWidth: low, bitmapHeight: high, buttonWidth: low + MARGIN_X, buttonHeight: high + MARGIN_Y });
      return changed();
    case TB.TB_SETBUTTONSIZE:
      Object.assign(bar, { buttonWidth: low, buttonHeight: high });
      return changed();
    case TB.TB_GETBUTTONSIZE: return bar.buttonHeight << 16 | bar.buttonWidth;
    case TB.TB_ADDSTRINGA: case TB.TB_ADDSTRINGW: {
      if (wParam) return -1; // from the resources of the program
      const first = bar.strings.length, unit = message === TB.TB_ADDSTRINGW ? 2 : 1;
      for (let from = lParam; from;) { // each ends with a zero, all of them with another
        const text = unit === 2 ? memory.readUTF16String(from) : memory.readCString(from);
        if (!text) break;
        bar.strings.push(text);
        from += (unit === 2 ? text.length + 1 : encodeMBCS(text).length + 1) * unit;
      }
      return first;
    }
    case TB.TB_GETBUTTONTEXTA: case TB.TB_GETBUTTONTEXTW:
      if (!named) return -1;
      if (lParam) if (message === TB.TB_GETBUTTONTEXTW) memory.writeUTF16String(lParam, named.text); else memory.writeCString(lParam, named.text);
      return named.text.length;
    case TB.TB_GETITEMRECT: return writeBox(layout(wnd).boxes[wParam]);
    case TB.TB_GETRECT: return writeBox(layout(wnd).boxes[at]);
    case TB.TB_HITTEST: return buttonAt(wnd, memory.readI32(lParam), memory.readI32(lParam + 4));
    case TB.TB_GETROWS: return layout(wnd).rows;
    case TB.TB_GETTOOLTIPS: return bar.tooltips ?? 0;
    case TB.TB_SETTOOLTIPS: bar.tooltips = wParam; return 0;
    case TB.TB_SETPARENT: { const before = bar.notified; bar.notified = wParam; return before; }
    default: return message >= TB.TB_FIRST && message <= TB.TB_LAST ? 0 : null;
  }
}
