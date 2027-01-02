import type { Emulator } from '../../emulator';
import { imageList } from '../image-list';
import * as TV from '../tree-view-constants';
import { clientSize } from './_helpers';
import { sendTo } from './mdi-client';
import { WM_NOTIFY } from '../types';
import type { WindowInfo } from './types';

export interface TreeItem {
  id: number;
  parent: number;
  children: number[];
  /** Null when the program is asked for it, as are pictures and children of -1 */
  text: string | null;
  image: number;
  selectedImage: number;
  /** Whether it says to have children; undefined when that depends on whether it has any */
  says?: number;
  state: number;
  lParam: number;
  /** Height in rows */
  rows: number;
}

/** State of a tree view. The top level are the children of item 0 */
export interface Tree {
  items: Map<number, TreeItem>;
  nextId: number;
  caret: number;
  dropTarget: number;
  /** Pixels that are scrolled out at the top and at the left */
  top: number;
  left: number;
  images: number;
  stateImages: number;
  indent: number;
  rowHeight?: number;
  background?: number;
  color?: number;
  lineColor?: number;
  insertMark?: { item: number; after: boolean };
  insertMarkColor: number;
  scrollTime: number;
  extendedStyle: number;
  toolTips: number;
  /** Item whose label the user is changing */
  editing: number;
  typed: string;
  typedAt: number;
  /** The button that is held down, and on what */
  press?: { item: number; on: number; x: number; y: number; right: boolean };
}

const DEFAULT_INDENT = 19, ICON_GAP = 3, LABEL_PADDING = 2, MIN_ROW = 16, FONT_SIZE = 11, CHECK_BOX = 16;
const SYSTEM_FONT = `${FONT_SIZE}px "Tahoma", "MS Sans Serif", sans-serif`;

export const isTreeView = ({ classInfo }: WindowInfo): boolean => /^systreeview32$/i.test(classInfo.baseClassName ?? classInfo.className);

const newRoot = (): TreeItem => ({ id: 0, parent: 0, children: [], text: '', image: 0, selectedImage: 0, state: TV.TVIS_EXPANDED, lParam: 0, rows: 0 });
export const treeOf = (wnd: WindowInfo): Tree => wnd.tree ??= {
  items: new Map([[0, newRoot()]]), nextId: 1, caret: 0, dropTarget: 0, top: 0, left: 0, images: 0, stateImages: 0, indent: DEFAULT_INDENT,
  insertMarkColor: 0, scrollTime: 300, extendedStyle: 0, toolTips: 0, editing: 0, typed: '', typedAt: 0,
};

/** Notifications come in Unicode when the parent is a Unicode window */
export const isWide = (emu: Emulator, wnd: WindowInfo): boolean => !!emu.handles.get<WindowInfo>(wnd.parent)?.unicode;

function withMemory<T>(emu: Emulator, size: number, use: (at: number) => T): T {
  const at = emu.allocHeap(size);
  for (let i = 0; i < size; i += 4) emu.memory.writeU32(at + i, 0);
  try { return use(at); } finally { emu.heapAllocSizes.delete(at); }
}

/** Tell the parent something; `fill` writes what follows the header and `read` gets what the program changed */
export function notifyTree<T = number>(emu: Emulator, wnd: WindowInfo, code: number | number[], fill?: (at: number, wide: boolean) => void, read?: (at: number, answer: number, wide: boolean) => T): T {
  const wide = isWide(emu, wnd), TEXT_ROOM = TV.MAX_LABEL * 2;
  return withMemory(emu, TV.SIZEOF_NMTREEVIEW + TEXT_ROOM, at => {
    [wnd.hwnd, wnd.controlId ?? 0, typeof code === 'number' ? code : code[wide ? 1 : 0]].forEach((value, i) => emu.memory.writeU32(at + i * 4, value >>> 0));
    fill?.(at, wide);
    const answer = sendTo(emu, wnd.parent, WM_NOTIFY, wnd.controlId ?? 0, at);
    return read ? read(at, answer, wide) : answer as T;
  });
}

/** An item as the program gets it in NMTREEVIEW */
function writeItem(emu: Emulator, wnd: WindowInfo, at: number, item: TreeItem | undefined): void {
  if (!item) return;
  const fields = [TV.TVIF_HANDLE | TV.TVIF_PARAM | TV.TVIF_STATE | TV.TVIF_IMAGE | TV.TVIF_SELECTEDIMAGE, item.id, item.state, 0xFFFFFFFF, 0, 0, item.image, item.selectedImage, hasChildren(emu, wnd, item) ? 1 : 0, item.lParam];
  fields.forEach((value, i) => emu.memory.writeU32(at + i * 4, value >>> 0));
}

/** TVN_* with an action, the items before and after, and a point */
export const notifyAbout = (emu: Emulator, wnd: WindowInfo, code: number[], action: number, before: TreeItem | undefined, after: TreeItem | undefined, x = 0, y = 0): number =>
  notifyTree(emu, wnd, code, at => {
    emu.memory.writeU32(at + 12, action);
    writeItem(emu, wnd, at + TV.NMTV_OLD, before);
    writeItem(emu, wnd, at + TV.NMTV_NEW, after);
    emu.memory.writeU32(at + TV.NMTV_POINT, x >>> 0);
    emu.memory.writeU32(at + TV.NMTV_POINT + 4, y >>> 0);
  });

/** Ask the program for something about an item that it keeps to itself */
function ask<T>(emu: Emulator, wnd: WindowInfo, item: TreeItem, mask: number, read: (at: number, wide: boolean) => T): T {
  return notifyTree(emu, wnd, TV.TVN_GETDISPINFO, at => {
    const to = at + TV.NMTVDISPINFO_ITEM;
    writeItem(emu, wnd, to, item.says === -1 && mask === TV.TVIF_CHILDREN ? { ...item, says: 0 } : item);
    emu.memory.writeU32(to, mask);
    emu.memory.writeU32(to + 16, at + TV.SIZEOF_NMTREEVIEW);
    emu.memory.writeU32(to + 20, TV.MAX_LABEL);
  }, (at, _answer, wide) => read(at + TV.NMTVDISPINFO_ITEM, wide));
}

const readText = (emu: Emulator, at: number, wide: boolean): string => (!at ? '' : wide ? emu.memory.readUTF16String(at) : emu.memory.readCString(at));

export const textOf = (emu: Emulator, wnd: WindowInfo, item: TreeItem): string =>
  item.text ?? ask(emu, wnd, item, TV.TVIF_TEXT, (at, wide) => readText(emu, emu.memory.readU32(at + 16), wide));

export function pictureOf(emu: Emulator, wnd: WindowInfo, item: TreeItem, selected: boolean): number {
  const own = selected ? item.selectedImage : item.image;
  return own === -1 ? ask(emu, wnd, item, selected ? TV.TVIF_SELECTEDIMAGE : TV.TVIF_IMAGE, at => emu.memory.readU32(at + (selected ? 28 : 24)) | 0) : own;
}

export function hasChildren(emu: Emulator, wnd: WindowInfo, item: TreeItem): boolean {
  if (item.says === undefined) return item.children.length > 0;
  return (item.says === -1 ? ask(emu, wnd, item, TV.TVIF_CHILDREN, at => emu.memory.readU32(at + 32)) : item.says) !== 0;
}

/** Items that are not in a closed branch, from the top down */
export function shownItems(tree: Tree): { item: TreeItem; depth: number }[] {
  const shown: { item: TreeItem; depth: number }[] = [];
  const visit = (id: number, depth: number) => {
    for (const child of tree.items.get(id)?.children ?? []) {
      const item = tree.items.get(child)!;
      shown.push({ item, depth });
      if (item.state & TV.TVIS_EXPANDED) visit(child, depth + 1);
    }
  };
  visit(0, 0);
  return shown;
}

export function treeFont(emu: Emulator, wnd: WindowInfo): string {
  const font = emu.handles.get<{ height: number; faceName?: string; weight?: number }>(wnd.hFont ?? 0);
  return font?.height && font.faceName ? `${(font.weight ?? 400) >= 700 ? 'bold ' : ''}${Math.abs(font.height)}px "${font.faceName}", "Tahoma", sans-serif` : SYSTEM_FONT;
}

let measure: OffscreenCanvasRenderingContext2D | null = null;
function widthOf(text: string, font: string): number {
  measure ??= new OffscreenCanvas(1, 1).getContext('2d');
  if (!measure) return text.length * 6;
  measure.font = font;
  return Math.ceil(measure.measureText(text).width);
}

export function rowHeight(emu: Emulator, wnd: WindowInfo): number {
  const tree = treeOf(wnd), size = Math.abs(emu.handles.get<{ height: number }>(wnd.hFont ?? 0)?.height || FONT_SIZE);
  return tree.rowHeight ?? Math.max(MIN_ROW, Math.ceil(size * 1.2) + 3, imageList(emu, tree.images)?.cy ?? 0, imageList(emu, tree.stateImages)?.cy ?? 0);
}

/** Where the parts of a row start, from the left edge of the tree */
export interface RowPlaces { button: number; state: number; icon: number; label: number; end: number }

export function placesOf(emu: Emulator, wnd: WindowInfo, item: TreeItem, depth: number): RowPlaces {
  const tree = treeOf(wnd), atRoot = wnd.style & TV.TVS_LINESATROOT && wnd.style & (TV.TVS_HASLINES | TV.TVS_HASBUTTONS) ? 1 : 0;
  const state = (depth + atRoot) * tree.indent, hasState = (item.state & TV.TVIS_STATEIMAGEMASK) !== 0;
  const icon = state + (!hasState ? 0 : tree.stateImages ? imageList(emu, tree.stateImages)?.cx ?? 0 : wnd.style & TV.TVS_CHECKBOXES ? CHECK_BOX : 0);
  const images = tree.images ? imageList(emu, tree.images) : null, label = icon + (images ? images.cx + ICON_GAP : 0);
  const font = treeFont(emu, wnd), width = widthOf(textOf(emu, wnd, item), item.state & TV.TVIS_BOLD ? `bold ${font.replace(/^bold /, '')}` : font);
  return { button: state - tree.indent, state, icon, label, end: label + width + 2 * LABEL_PADDING };
}

export interface Row { item: TreeItem; depth: number; top: number; height: number }

/** All rows that are not in closed branches; `top` counts from the first one */
export function rowsOf(emu: Emulator, wnd: WindowInfo): Row[] {
  const height = rowHeight(emu, wnd);
  let top = 0;
  return shownItems(treeOf(wnd)).map(({ item, depth }) => {
    const row = { item, depth, top, height: item.rows * height };
    top += row.height;
    return row;
  });
}

export function hitTest(emu: Emulator, wnd: WindowInfo, x: number, y: number): { item: number; on: number } {
  const { cw, ch } = clientSize(wnd), tree = treeOf(wnd);
  const outside = (y < 0 ? TV.TVHT_ABOVE : y >= ch ? TV.TVHT_BELOW : 0) | (x < 0 ? TV.TVHT_TOLEFT : x >= cw ? TV.TVHT_TORIGHT : 0);
  if (outside) return { item: 0, on: outside };
  const row = rowsOf(emu, wnd).find(({ top, height }) => y + tree.top >= top && y + tree.top < top + height);
  if (!row) return { item: 0, on: TV.TVHT_NOWHERE };
  const places = placesOf(emu, wnd, row.item, row.depth), at = x + tree.left;
  const onButton = at >= places.button && at < places.state && !!(wnd.style & TV.TVS_HASBUTTONS) && places.button >= 0 && hasChildren(emu, wnd, row.item);
  const on = onButton ? TV.TVHT_ONITEMBUTTON : at < places.state ? TV.TVHT_ONITEMINDENT : at < places.icon ? TV.TVHT_ONITEMSTATEICON
    : at < places.label ? TV.TVHT_ONITEMICON : at < places.end ? TV.TVHT_ONITEMLABEL : TV.TVHT_ONITEMRIGHT;
  return { item: row.item.id, on };
}

/** Something about the tree looks different now */
export const treeChanged = (emu: Emulator): void => emu.notifyControlOverlays();

export function scrollTree(emu: Emulator, wnd: WindowInfo, top: number): void {
  const rows = rowsOf(emu, wnd), last = rows[rows.length - 1], tree = treeOf(wnd), height = last ? last.top + last.height : 0;
  tree.top = Math.max(0, Math.min(top, height - clientSize(wnd).ch));
  treeChanged(emu);
}

const isInside = (tree: Tree, id: number, branch: number): boolean => {
  for (let at = id; at; at = tree.items.get(at)?.parent ?? 0) if (at === branch) return true;
  return false;
};

/** Open the branches that an item is in and scroll to it; true when that moved anything */
export function ensureVisible(emu: Emulator, wnd: WindowInfo, id: number): boolean {
  const tree = treeOf(wnd), item = tree.items.get(id), branches: TreeItem[] = [];
  if (!item || !id) return false;
  for (let at = tree.items.get(item.parent); at?.id; at = tree.items.get(at.parent)) branches.unshift(at);
  let moved = false;
  for (const branch of branches) if (!(branch.state & TV.TVIS_EXPANDED)) moved = expand(emu, wnd, branch.id, TV.TVE_EXPAND, true) || moved;
  const row = rowsOf(emu, wnd).find(one => one.item === item), { ch } = clientSize(wnd);
  if (!row) return moved;
  const top = row.top < tree.top ? row.top : row.top + row.height > tree.top + ch ? row.top + row.height - ch : tree.top;
  if (top === tree.top) return moved;
  scrollTree(emu, wnd, top);
  return true;
}

export function select(emu: Emulator, wnd: WindowInfo, id: number, cause: number): boolean {
  const tree = treeOf(wnd), before = tree.items.get(tree.caret || -1), after = tree.items.get(id || -1);
  if (id && !after) return false;
  if (before === after) return true;
  if (notifyAbout(emu, wnd, TV.TVN_SELCHANGING, cause, before, after)) return false;
  if (before) before.state &= ~TV.TVIS_SELECTED;
  tree.caret = id;
  if (after) {
    after.state |= TV.TVIS_SELECTED;
    if (wnd.style & TV.TVS_SINGLEEXPAND && cause !== TV.TVC_UNKNOWN) {
      if (before && !isInside(tree, id, before.id)) expand(emu, wnd, before.id, TV.TVE_COLLAPSE, true);
      expand(emu, wnd, id, TV.TVE_EXPAND, true);
    }
    ensureVisible(emu, wnd, id);
  }
  treeChanged(emu);
  notifyAbout(emu, wnd, TV.TVN_SELCHANGED, cause, before, after);
  return true;
}

/** Open or close a branch; false when nothing changed. Messages only tell the program when it opens for the first time */
export function expand(emu: Emulator, wnd: WindowInfo, id: number, how: number, byUser: boolean): boolean {
  const tree = treeOf(wnd), item = tree.items.get(id || -1), isOpen = !!item && !!(item.state & TV.TVIS_EXPANDED);
  const action = (how & TV.TVE_ACTIONS) === TV.TVE_TOGGLE ? (isOpen ? TV.TVE_COLLAPSE : TV.TVE_EXPAND) : how & TV.TVE_ACTIONS, open = action === TV.TVE_EXPAND;
  if (!item || !hasChildren(emu, wnd, item) || (isOpen === open && !(how & TV.TVE_COLLAPSERESET))) return false;
  const tell = byUser || (open && !(item.state & TV.TVIS_EXPANDEDONCE));
  if (tell && notifyAbout(emu, wnd, TV.TVN_ITEMEXPANDING, action, undefined, item)) return false;
  if (!item.children.length && open) return false; // the program did not add any
  if (!open && id !== tree.caret && isInside(tree, tree.caret, id) && !select(emu, wnd, id, TV.TVC_UNKNOWN)) return false;
  item.state = open ? item.state | TV.TVIS_EXPANDED | TV.TVIS_EXPANDEDONCE : item.state & ~TV.TVIS_EXPANDED;
  if (!open && how & TV.TVE_COLLAPSERESET) {
    for (const child of [...item.children]) remove(emu, wnd, child);
    item.state &= ~TV.TVIS_EXPANDEDONCE;
  }
  scrollTree(emu, wnd, tree.top);
  if (tell) notifyAbout(emu, wnd, TV.TVN_ITEMEXPANDED, action, undefined, item);
  return true;
}

/** Take an item away with everything below it */
export function remove(emu: Emulator, wnd: WindowInfo, id: number): boolean {
  const tree = treeOf(wnd), item = tree.items.get(id);
  if (!item) return false;
  if (id && isInside(tree, tree.caret, id)) {
    const siblings = tree.items.get(item.parent)?.children ?? [], at = siblings.indexOf(id);
    select(emu, wnd, siblings[at + 1] ?? siblings[at - 1] ?? item.parent, TV.TVC_UNKNOWN);
  } else if (!id) {
    tree.caret = 0;
  }
  const drop = (one: TreeItem) => {
    for (const child of [...one.children]) { const found = tree.items.get(child); if (found) drop(found); }
    if (!one.id) return;
    notifyAbout(emu, wnd, TV.TVN_DELETEITEM, 0, one, undefined);
    tree.items.delete(one.id);
    if (tree.dropTarget === one.id) tree.dropTarget = 0;
    if (tree.editing === one.id) tree.editing = 0;
  };
  drop(item);
  const parent = tree.items.get(item.parent);
  if (id && parent) parent.children = parent.children.filter(child => child !== id);
  if (!id) item.children = [];
  scrollTree(emu, wnd, tree.top);
  return true;
}

/** Start to change a label; the page shows a text field */
export function editLabel(emu: Emulator, wnd: WindowInfo, id: number): boolean {
  const tree = treeOf(wnd), item = tree.items.get(id || -1);
  if (!item || !(wnd.style & TV.TVS_EDITLABELS)) return false;
  ensureVisible(emu, wnd, id);
  if (notifyLabel(emu, wnd, TV.TVN_BEGINLABELEDIT, item, textOf(emu, wnd, item))) return false;
  tree.editing = id;
  treeChanged(emu);
  return true;
}

/** `text` is null when the user gave up */
export function endEdit(emu: Emulator, wnd: WindowInfo, text: string | null): void {
  const tree = treeOf(wnd), item = tree.items.get(tree.editing || -1);
  tree.editing = 0;
  if (!item) return;
  if (notifyLabel(emu, wnd, TV.TVN_ENDLABELEDIT, item, text) && text !== null) {
    if (item.text !== null) item.text = text;
    else notifyLabel(emu, wnd, TV.TVN_SETDISPINFO, item, text);
  }
  treeChanged(emu);
}

const notifyLabel = (emu: Emulator, wnd: WindowInfo, code: number[], item: TreeItem, text: string | null): number => notifyTree(emu, wnd, code, (at, wide) => {
  const to = at + TV.NMTVDISPINFO_ITEM, room = at + TV.SIZEOF_NMTREEVIEW;
  writeItem(emu, wnd, to, item);
  emu.memory.writeU32(to, TV.TVIF_HANDLE | TV.TVIF_PARAM | TV.TVIF_STATE | TV.TVIF_TEXT);
  if (text === null) return;
  const short = text.slice(0, TV.MAX_LABEL - 1);
  if (wide) emu.memory.writeUTF16String(room, short); else emu.memory.writeCString(room, short);
  emu.memory.writeU32(to + 16, room);
  emu.memory.writeU32(to + 20, short.length + 1);
});
