import type { Emulator } from '../../emulator';
import { createImageList, imageList } from '../image-list';
import * as TV from '../tree-view-constants';
import { CCM_GETUNICODEFORMAT, CCM_SETUNICODEFORMAT, WM_SETFONT, WM_SIZE } from '../types';
import { clientSize } from './_helpers';
import { treeInput } from './tree-view-input';
import {
  editLabel, endEdit, ensureVisible, expand, hasChildren, hitTest, pictureOf, placesOf, remove, rowHeight, rowsOf, scrollTree, select, textOf, treeChanged, treeOf,
  type TreeItem,
} from './tree-view';
import type { WindowInfo } from './types';

const WIDE_MESSAGES = [TV.TVM_INSERTITEMW, TV.TVM_GETITEMW, TV.TVM_SETITEMW, TV.TVM_GETISEARCHSTRINGW];
const MIN_INDENT = 16, NO_COLOR = 0xFFFFFFFF, INTEGRAL_OFFSET = 40;

/** Messages to a tree view; null for those of every window */
export function treeViewMessage(emu: Emulator, wnd: WindowInfo, message: number, wParam: number, lParam: number, wide: boolean): number | null | undefined {
  const tree = treeOf(wnd), { memory } = emu, { items } = tree;
  if (message === WM_SIZE || message === WM_SETFONT) {
    if (message === WM_SETFONT) wnd.hFont = wParam;
    scrollTree(emu, wnd, tree.top);
    return message === WM_SIZE ? 0 : null;
  }
  if (message === CCM_GETUNICODEFORMAT) return emu.handles.get<WindowInfo>(wnd.parent)?.unicode ? 1 : 0;
  if (message === CCM_SETUNICODEFORMAT) return wide ? 1 : 0;
  if (message < TV.TVM_FIRST || message > TV.TVM_LAST) return treeInput(emu, wnd, message, wParam, lParam);

  const wideText = wide || WIDE_MESSAGES.includes(message), get = (id: number) => items.get(id || -1);
  const branch = (id: number) => items.get(id === TV.TVI_ROOT ? 0 : id);
  const read = (at: number) => (wideText ? memory.readUTF16String(at) : memory.readCString(at));
  const write = (at: number, room: number, text: string): number => {
    if (!at || room <= 0) return 0;
    const short = text.slice(0, room - 1);
    if (wideText) memory.writeUTF16String(at, short); else memory.writeCString(at, short);
    return short.length;
  };
  /** Take over the fields of a TVITEM that its mask names */
  const put = (item: TreeItem, at: number): void => {
    const field = (index: number) => memory.readU32(at + index * 4), mask = field(0);
    if (mask & TV.TVIF_TEXT) item.text = field(4) === TV.LPSTR_TEXTCALLBACK ? null : field(4) ? read(field(4)) : '';
    if (mask & TV.TVIF_IMAGE) item.image = field(6) | 0;
    if (mask & TV.TVIF_SELECTEDIMAGE) item.selectedImage = field(7) | 0;
    if (mask & TV.TVIF_CHILDREN) item.says = field(8) | 0;
    if (mask & TV.TVIF_PARAM) item.lParam = field(9);
    if (mask & TV.TVIF_INTEGRAL) item.rows = Math.max(1, memory.readU32(at + INTEGRAL_OFFSET));
    if (mask & TV.TVIF_STATE) {
      item.state = item.state & ~field(3) | field(2) & field(3);
      if (item.state & TV.TVIS_SELECTED && item.id !== tree.caret) select(emu, wnd, item.id, TV.TVC_UNKNOWN);
    }
  };
  const color = (key: 'background' | 'color' | 'lineColor'): number => {
    const before = tree[key] ?? NO_COLOR;
    tree[key] = lParam >>> 0 >= 0xFF000000 ? undefined : lParam;
    treeChanged(emu);
    return before;
  };
  const sorted = (parent: TreeItem, compare: (a: TreeItem, b: TreeItem) => number) => {
    parent.children = parent.children.map(id => items.get(id)!).sort(compare).map(({ id }) => id);
    treeChanged(emu);
    return 1;
  };
  const byText = (a: TreeItem, b: TreeItem) => textOf(emu, wnd, a).localeCompare(textOf(emu, wnd, b), undefined, { sensitivity: 'base' });

  switch (message) {
    case TV.TVM_INSERTITEMA:
    case TV.TVM_INSERTITEMW: {
      const parent = branch(memory.readU32(lParam)), after = memory.readU32(lParam + 4);
      if (!parent) return 0;
      const item: TreeItem = { id: tree.nextId++, parent: parent.id, children: [], text: '', image: 0, selectedImage: 0, state: wnd.style & TV.TVS_CHECKBOXES ? 0x1000 : 0, lParam: 0, rows: 1 };
      items.set(item.id, item);
      put(item, lParam + TV.INSERT_ITEM);
      const before = after === TV.TVI_SORT ? parent.children.findIndex(id => byText(item, items.get(id)!) < 0) : after === TV.TVI_FIRST ? 0 : parent.children.indexOf(after) + 1 || -1;
      parent.children.splice(before < 0 ? parent.children.length : before, 0, item.id);
      treeChanged(emu);
      return item.id;
    }
    case TV.TVM_DELETEITEM: return remove(emu, wnd, lParam === TV.TVI_ROOT ? 0 : lParam) ? 1 : 0;
    case TV.TVM_EXPAND: return expand(emu, wnd, lParam, wParam, false) ? 1 : 0;
    case TV.TVM_GETITEMRECT: { // the item is in the rectangle when this is called
      const row = rowsOf(emu, wnd).find(({ item }) => item.id === memory.readU32(lParam)), { cw, ch } = clientSize(wnd);
      if (!row || row.top + row.height <= tree.top || row.top >= tree.top + ch) return 0;
      const places = placesOf(emu, wnd, row.item, row.depth), top = row.top - tree.top;
      (wParam ? [places.label - tree.left, top, places.end - tree.left, top + row.height] : [0, top, cw, top + row.height]).forEach((value, i) => memory.writeU32(lParam + i * 4, value >>> 0));
      return 1;
    }
    case TV.TVM_GETCOUNT: return items.size - 1;
    case TV.TVM_GETINDENT: return tree.indent;
    case TV.TVM_SETINDENT: tree.indent = Math.max(MIN_INDENT, wParam); treeChanged(emu); return 0;
    case TV.TVM_GETIMAGELIST: return wParam === TV.TVSIL_STATE ? tree.stateImages : tree.images;
    case TV.TVM_SETIMAGELIST: {
      const key = wParam === TV.TVSIL_STATE ? 'stateImages' : 'images', before = tree[key];
      tree[key] = lParam;
      treeChanged(emu);
      return before;
    }
    case TV.TVM_GETNEXTITEM: return nextItem(emu, wnd, wParam, lParam === TV.TVI_ROOT ? 0 : lParam);
    case TV.TVM_SELECTITEM:
      switch (wParam & 0xF) {
        case TV.TVGN_CARET: return select(emu, wnd, lParam, TV.TVC_UNKNOWN) ? 1 : 0;
        case TV.TVGN_DROPHILITE: {
          const before = get(tree.dropTarget), item = get(lParam);
          if (before) before.state &= ~TV.TVIS_DROPHILITED;
          if (item) item.state |= TV.TVIS_DROPHILITED;
          tree.dropTarget = item?.id ?? 0;
          treeChanged(emu);
          return 1;
        }
        case TV.TVGN_FIRSTVISIBLE: {
          ensureVisible(emu, wnd, lParam);
          const row = rowsOf(emu, wnd).find(({ item }) => item.id === lParam);
          if (row) scrollTree(emu, wnd, row.top);
          return row ? 1 : 0;
        }
        default: return 0;
      }
    case TV.TVM_GETITEMA:
    case TV.TVM_GETITEMW: {
      const item = get(memory.readU32(lParam + 4)), mask = memory.readU32(lParam), set = (index: number, value: number) => memory.writeU32(lParam + index * 4, value >>> 0);
      if (!item) return 0;
      if (mask & TV.TVIF_TEXT) write(memory.readU32(lParam + 16), memory.readU32(lParam + 20), textOf(emu, wnd, item));
      if (mask & TV.TVIF_STATE) set(2, item.state);
      if (mask & TV.TVIF_IMAGE) set(6, pictureOf(emu, wnd, item, false));
      if (mask & TV.TVIF_SELECTEDIMAGE) set(7, pictureOf(emu, wnd, item, true));
      if (mask & TV.TVIF_CHILDREN) set(8, hasChildren(emu, wnd, item) ? 1 : 0);
      set(9, item.lParam); // programs rely on getting this without asking
      if (mask & TV.TVIF_INTEGRAL) memory.writeU32(lParam + INTEGRAL_OFFSET, item.rows);
      return 1;
    }
    case TV.TVM_SETITEMA:
    case TV.TVM_SETITEMW: {
      const item = get(memory.readU32(lParam + 4));
      if (!item) return 0;
      put(item, lParam);
      treeChanged(emu);
      return 1;
    }
    case TV.TVM_GETITEMSTATE: return (get(wParam)?.state ?? 0) & lParam;
    case TV.TVM_EDITLABELA:
    case TV.TVM_EDITLABELW: editLabel(emu, wnd, lParam); return 0; // the text field is part of the page
    case TV.TVM_GETEDITCONTROL: return 0;
    case TV.TVM_ENDEDITLABELNOW: {
      const editing = tree.editing !== 0;
      if (editing) endEdit(emu, wnd, wParam ? null : wnd.domInput?.value ?? null);
      return editing ? 1 : 0;
    }
    case TV.TVM_GETVISIBLECOUNT: return Math.floor(clientSize(wnd).ch / rowHeight(emu, wnd));
    case TV.TVM_HITTEST: { // point, flags, item
      const { item, on } = hitTest(emu, wnd, memory.readU32(lParam) | 0, memory.readU32(lParam + 4) | 0);
      memory.writeU32(lParam + 8, on);
      memory.writeU32(lParam + 12, item);
      return item;
    }
    case TV.TVM_CREATEDRAGIMAGE: {
      const item = get(lParam), list = imageList(emu, tree.images), picture = item && list?.pictures[pictureOf(emu, wnd, item, false)];
      if (!list || !picture) return 0;
      const handle = createImageList(emu, list.cx, list.cy, true), made = imageList(emu, handle)!;
      made.pictures.push(picture);
      made.images.push(list.images[list.pictures.indexOf(picture)]);
      return handle;
    }
    case TV.TVM_SORTCHILDREN: {
      const parent = branch(lParam);
      return parent ? sorted(parent, byText) : 0;
    }
    case TV.TVM_SORTCHILDRENCB: { // parent, function, value for it
      const parent = branch(memory.readU32(lParam)), compare = memory.readU32(lParam + 4), value = memory.readU32(lParam + 8);
      return parent ? sorted(parent, (a, b) => (emu.callCallback(compare, [a.lParam, b.lParam, value]) ?? 0) | 0) : 0;
    }
    case TV.TVM_ENSUREVISIBLE: return ensureVisible(emu, wnd, lParam) ? 1 : 0;
    case TV.TVM_GETISEARCHSTRINGA:
    case TV.TVM_GETISEARCHSTRINGW: if (lParam) write(lParam, TV.MAX_LABEL, tree.typed); return tree.typed.length;
    case TV.TVM_SETTOOLTIPS: { const before = tree.toolTips; tree.toolTips = wParam; return before; }
    case TV.TVM_GETTOOLTIPS: return tree.toolTips;
    case TV.TVM_SETINSERTMARK: tree.insertMark = lParam ? { item: lParam, after: wParam !== 0 } : undefined; treeChanged(emu); return 1;
    case TV.TVM_SETITEMHEIGHT: {
      const before = rowHeight(emu, wnd);
      tree.rowHeight = wParam === 0xFFFFFFFF ? undefined : Math.max(1, wParam);
      scrollTree(emu, wnd, tree.top);
      return before;
    }
    case TV.TVM_GETITEMHEIGHT: return rowHeight(emu, wnd);
    case TV.TVM_SETBKCOLOR: return color('background');
    case TV.TVM_SETTEXTCOLOR: return color('color');
    case TV.TVM_SETLINECOLOR: return color('lineColor');
    case TV.TVM_GETBKCOLOR: return tree.background ?? NO_COLOR;
    case TV.TVM_GETTEXTCOLOR: return tree.color ?? NO_COLOR;
    case TV.TVM_GETLINECOLOR: return tree.lineColor ?? 0xFF000000;
    case TV.TVM_SETINSERTMARKCOLOR: { const before = tree.insertMarkColor; tree.insertMarkColor = lParam; treeChanged(emu); return before; }
    case TV.TVM_GETINSERTMARKCOLOR: return tree.insertMarkColor;
    case TV.TVM_SETSCROLLTIME: { const before = tree.scrollTime; tree.scrollTime = Math.max(100, wParam); return before; }
    case TV.TVM_GETSCROLLTIME: return tree.scrollTime;
    case TV.TVM_MAPACCIDTOHTREEITEM: return items.has(wParam) ? wParam : 0;
    case TV.TVM_MAPHTREEITEMTOACCID: return items.has(wParam) ? wParam : 0;
    case TV.TVM_SETEXTENDEDSTYLE: tree.extendedStyle = (wParam ? tree.extendedStyle & ~wParam | lParam & wParam : lParam) >>> 0; return 0;
    case TV.TVM_GETEXTENDEDSTYLE: return tree.extendedStyle;
    default: return 0;
  }
}

function nextItem(emu: Emulator, wnd: WindowInfo, which: number, id: number): number {
  const tree = treeOf(wnd), item = tree.items.get(id), siblings = tree.items.get(item?.parent ?? 0)?.children ?? [], at = siblings.indexOf(id);
  const rows = () => rowsOf(emu, wnd), rowAt = () => rows().findIndex(row => row.item.id === id);
  switch (which) {
    case TV.TVGN_ROOT: return tree.items.get(0)!.children[0] ?? 0;
    case TV.TVGN_NEXT: return at < 0 ? 0 : siblings[at + 1] ?? 0;
    case TV.TVGN_PREVIOUS: return siblings[at - 1] ?? 0;
    case TV.TVGN_PARENT: return item?.parent ?? 0;
    case TV.TVGN_CHILD: return item?.children[0] ?? 0;
    case TV.TVGN_FIRSTVISIBLE: return rows().find(({ top, height }) => top + height > tree.top)?.item.id ?? 0;
    case TV.TVGN_NEXTVISIBLE: { const row = rowAt(); return row < 0 ? 0 : rows()[row + 1]?.item.id ?? 0; }
    case TV.TVGN_PREVIOUSVISIBLE: return rows()[rowAt() - 1]?.item.id ?? 0;
    case TV.TVGN_LASTVISIBLE: { const all = rows(); return all[all.length - 1]?.item.id ?? 0; }
    case TV.TVGN_DROPHILITE: return tree.dropTarget;
    case TV.TVGN_CARET: return tree.caret;
    default: return 0;
  }
}
