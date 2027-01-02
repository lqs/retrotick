import type { Emulator } from '../../emulator';
import { imageList } from '../image-list';
import { NM_CLICK, NM_DBLCLK, NM_KILLFOCUS, NM_RCLICK, NM_RDBLCLK, NM_RETURN, NM_SETFOCUS } from '../list-view-constants';
import * as TV from '../tree-view-constants';
import {
  VK_DOWN, VK_END, VK_F2, VK_HOME, VK_LEFT, VK_NEXT, VK_PRIOR, VK_RETURN, VK_RIGHT, VK_SPACE, VK_UP, VK_BACK, VK_ADD, VK_SUBTRACT, VK_MULTIPLY, WM_CHAR, WM_CONTEXTMENU, WM_KEYDOWN, WM_KILLFOCUS,
  WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_RBUTTONDBLCLK, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SETFOCUS,
} from '../types';
import { clientSize } from './_helpers';
import { setFocus } from './activation';
import { sendTo } from './mdi-client';
import {
  editLabel, expand, hasChildren, hitTest, notifyAbout, notifyTree, pictureOf, placesOf, rowHeight, rowsOf, select, textOf, treeChanged, treeFont, treeOf,
} from './tree-view';
import type { WindowInfo } from './types';

const DRAG_DISTANCE = 4, TYPING_PAUSE_MS = 1000;
const ON_ITEM = TV.TVHT_ONITEMICON | TV.TVHT_ONITEMLABEL | TV.TVHT_ONITEMSTATEICON;
const UNCHECKED = 0x1000, CHECKED = 0x2000;

const signed = (word: number): number => word << 16 >> 16;

/** The check box of an item changes its state when it is clicked or Space is pressed */
function toggleCheck(emu: Emulator, wnd: WindowInfo, id: number): void {
  const item = treeOf(wnd).items.get(id || -1);
  if (!item || !(wnd.style & TV.TVS_CHECKBOXES)) return;
  item.state = item.state & ~TV.TVIS_STATEIMAGEMASK | ((item.state & TV.TVIS_STATEIMAGEMASK) === CHECKED ? UNCHECKED : CHECKED);
  treeChanged(emu);
}

/** Mouse and keyboard; null for messages that mean nothing here */
export function treeInput(emu: Emulator, wnd: WindowInfo, message: number, wParam: number, lParam: number): number | null {
  const tree = treeOf(wnd), x = signed(lParam), y = lParam >> 16;
  switch (message) {
    case WM_SETFOCUS:
    case WM_KILLFOCUS:
      notifyTree(emu, wnd, message === WM_SETFOCUS ? NM_SETFOCUS : NM_KILLFOCUS);
      treeChanged(emu);
      return 0;
    case WM_LBUTTONDOWN:
    case WM_RBUTTONDOWN: {
      const { item, on } = hitTest(emu, wnd, x, y);
      setFocus(emu, wnd.hwnd);
      tree.press = undefined;
      if (message === WM_LBUTTONDOWN && on === TV.TVHT_ONITEMBUTTON) expand(emu, wnd, item, TV.TVE_TOGGLE, true);
      else tree.press = { item, on, x, y, right: message === WM_RBUTTONDOWN };
      return 0;
    }
    case WM_MOUSEMOVE: {
      const { press } = tree;
      if (!press?.item || !(press.on & ON_ITEM) || wnd.style & TV.TVS_DISABLEDRAGDROP || Math.max(Math.abs(x - press.x), Math.abs(y - press.y)) < DRAG_DISTANCE) return 0;
      tree.press = undefined;
      notifyAbout(emu, wnd, press.right ? TV.TVN_BEGINRDRAG : TV.TVN_BEGINDRAG, 0, undefined, tree.items.get(press.item), press.x, press.y);
      return 0;
    }
    case WM_LBUTTONUP: {
      const { press } = tree;
      tree.press = undefined;
      if (!press || press.right || notifyTree(emu, wnd, NM_CLICK) || !press.item) return 0;
      if (press.on === TV.TVHT_ONITEMSTATEICON) { toggleCheck(emu, wnd, press.item); return 0; }
      if (!(press.on & ON_ITEM) && !(wnd.style & TV.TVS_FULLROWSELECT)) return 0;
      if (press.item === tree.caret && press.on === TV.TVHT_ONITEMLABEL) editLabel(emu, wnd, press.item);
      else select(emu, wnd, press.item, TV.TVC_BYMOUSE);
      return 0;
    }
    case WM_RBUTTONUP: {
      const { press } = tree;
      tree.press = undefined;
      if (!press?.right || notifyTree(emu, wnd, NM_RCLICK)) return 0;
      const at = (emu.callApi('USER32.DLL:GetMessagePos') ?? 0) >>> 0;
      sendTo(emu, wnd.parent, WM_CONTEXTMENU, wnd.hwnd, at);
      return 0;
    }
    case WM_LBUTTONDBLCLK: {
      const { item, on } = hitTest(emu, wnd, x, y);
      if (on === TV.TVHT_ONITEMBUTTON) { expand(emu, wnd, item, TV.TVE_TOGGLE, true); return 0; }
      if (on === TV.TVHT_ONITEMSTATEICON) { tree.press = { item, on, x, y, right: false }; return 0; } // as two clicks
      if (!notifyTree(emu, wnd, NM_DBLCLK) && on & ON_ITEM) expand(emu, wnd, item, TV.TVE_TOGGLE, true);
      return 0;
    }
    case WM_RBUTTONDBLCLK: notifyTree(emu, wnd, NM_RDBLCLK); return 0;
    case WM_KEYDOWN: key(emu, wnd, wParam, lParam); return 0;
    case WM_CHAR: typed(emu, wnd, String.fromCharCode(wParam)); return 0;
    default: return null;
  }
}

function key(emu: Emulator, wnd: WindowInfo, code: number, lParam: number): void {
  const tree = treeOf(wnd), item = tree.items.get(tree.caret || -1), rows = rowsOf(emu, wnd), at = rows.findIndex(row => row.item === item);
  notifyTree(emu, wnd, TV.TVN_KEYDOWN, where => { // key, flags: a word and a double word side by side
    emu.memory.writeU16(where + 12, code);
    emu.memory.writeU32(where + 14, lParam >>> 0);
  });
  const go = (to: number) => { const row = rows[Math.max(0, Math.min(rows.length - 1, to))]; if (row) select(emu, wnd, row.item.id, TV.TVC_BYKEYBOARD); };
  const page = Math.max(1, Math.floor(clientSize(wnd).ch / rowHeight(emu, wnd)) - 1);
  switch (code) {
    case VK_UP: go(at - 1); break;
    case VK_DOWN: go(at + 1); break;
    case VK_PRIOR: go(at - page); break;
    case VK_NEXT: go(at + page); break;
    case VK_HOME: go(0); break;
    case VK_END: go(rows.length - 1); break;
    case VK_LEFT: if (item && !expand(emu, wnd, item.id, TV.TVE_COLLAPSE, true) && item.parent) select(emu, wnd, item.parent, TV.TVC_BYKEYBOARD); break;
    case VK_RIGHT: if (item && !expand(emu, wnd, item.id, TV.TVE_EXPAND, true) && item.children[0]) select(emu, wnd, item.children[0], TV.TVC_BYKEYBOARD); break;
    case VK_BACK: if (item?.parent) select(emu, wnd, item.parent, TV.TVC_BYKEYBOARD); break;
    case VK_ADD: expand(emu, wnd, tree.caret, TV.TVE_EXPAND, true); break;
    case VK_SUBTRACT: expand(emu, wnd, tree.caret, TV.TVE_COLLAPSE, true); break;
    case VK_MULTIPLY: openAll(emu, wnd, tree.caret); break;
    case VK_RETURN: notifyTree(emu, wnd, NM_RETURN); break;
    case VK_SPACE: if (!tree.typed || performance.now() - tree.typedAt > TYPING_PAUSE_MS) toggleCheck(emu, wnd, tree.caret); break;
    case VK_F2: editLabel(emu, wnd, tree.caret); break;
  }
}

function openAll(emu: Emulator, wnd: WindowInfo, id: number): void {
  expand(emu, wnd, id, TV.TVE_EXPAND, true);
  for (const child of treeOf(wnd).items.get(id)?.children ?? []) openAll(emu, wnd, child);
}

/** Go to the next item that begins with what is typed */
function typed(emu: Emulator, wnd: WindowInfo, char: string): void {
  const tree = treeOf(wnd), now = performance.now(), fresh = now - tree.typedAt > TYPING_PAUSE_MS || !tree.typed;
  if (char < ' ' || (fresh && char === ' ')) return;
  tree.typed = (fresh ? '' : tree.typed) + char.toLowerCase();
  tree.typedAt = now;
  const rows = rowsOf(emu, wnd), at = Math.max(0, rows.findIndex(({ item }) => item.id === tree.caret)), from = fresh ? at + 1 : at;
  const found = [...rows.slice(from), ...rows.slice(0, from)].find(({ item }) => textOf(emu, wnd, item).toLowerCase().startsWith(tree.typed));
  if (found) select(emu, wnd, found.item.id, TV.TVC_BYKEYBOARD);
}

/** What the page needs to draw a tree view */
export interface TreeView {
  rows: TreeRow[];
  height: number;
  rowHeight: number;
  indent: number;
  top: number;
  font: string;
  focused: boolean;
  editing: number;
  background?: number;
  color?: number;
  lineColor?: number;
  mark?: { top: number; left: number; color: number };
}

export interface TreeRow {
  id: number;
  top: number;
  height: number;
  text: string;
  places: ReturnType<typeof placesOf>;
  /** For each level outside this one, whether its line goes on below; then the same for the item itself */
  goesOn: boolean[];
  first: boolean;
  /** Undefined without a button */
  open?: boolean;
  state: number;
  picture?: string;
  overlay?: string;
  statePicture?: string;
  /** Of a check box that the control draws itself */
  checked?: boolean;
}

export function viewTree(emu: Emulator, wnd: WindowInfo): TreeView {
  const tree = treeOf(wnd), rows = rowsOf(emu, wnd), images = imageList(emu, tree.images), states = imageList(emu, tree.stateImages), last = rows[rows.length - 1];
  const goesOn = (id: number): boolean[] => {
    const item = tree.items.get(id);
    if (!item?.id) return [];
    const siblings = tree.items.get(item.parent)!.children;
    return [...goesOn(item.parent), siblings[siblings.length - 1] !== id];
  };
  const view: TreeView = {
    rows: rows.map(({ item, depth, top, height }) => {
      const stateIndex = (item.state & TV.TVIS_STATEIMAGEMASK) >> 12;
      return {
        id: item.id, top, height, text: textOf(emu, wnd, item), places: placesOf(emu, wnd, item, depth), goesOn: goesOn(item.id),
        first: !item.parent && tree.items.get(0)!.children[0] === item.id,
        open: hasChildren(emu, wnd, item) ? !!(item.state & TV.TVIS_EXPANDED) : undefined, state: item.state,
        picture: images?.images[pictureOf(emu, wnd, item, item.id === tree.caret)],
        overlay: images?.images[images.overlays[(item.state & TV.TVIS_OVERLAYMASK) >> 8]],
        statePicture: stateIndex ? states?.images[stateIndex] : undefined,
        checked: !states && stateIndex && wnd.style & TV.TVS_CHECKBOXES ? stateIndex === CHECKED >> 12 : undefined,
      };
    }),
    height: last ? last.top + last.height : 0, rowHeight: rowHeight(emu, wnd), indent: tree.indent, top: tree.top, font: treeFont(emu, wnd),
    focused: emu.focusedWindow === wnd.hwnd, editing: tree.editing, background: tree.background, color: tree.color, lineColor: tree.lineColor,
  };
  const marked = view.rows.find(({ id }) => id === tree.insertMark?.item);
  if (marked) view.mark = { top: marked.top + (tree.insertMark!.after ? marked.height : 0), left: marked.places.icon, color: tree.insertMarkColor };
  return view;
}
