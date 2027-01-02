import type { Emulator } from '../emulator';
import { findResourceForModule } from './kernel32/resource';
import { IDC_APPLY, IDC_BACK, IDC_FINISH, IDC_LINE, IDC_NEXT, IDC_TABS, IDHELP, PSP, PSP_DLGINDIRECT } from './prop-sheet-constants';
import { IDCANCEL, IDOK, WS_CAPTION, WS_CHILD, WS_DISABLED, WS_POPUP, WS_SYSMENU, WS_THICKFRAME, WS_VISIBLE } from './types';

const RT_DIALOG = 5;
const DS_MODALFRAME = 0x80, DS_SETFONT = 0x40, DS_CONTROL = 0x400;
const WS_TABSTOP = 0x10000, SS_SUNKEN = 0x1000, BS_DEFPUSHBUTTON = 1;
/** Templates given by address do not tell their size */
const MAX_TEMPLATE = 0x4000;
/** Sizes in dialog units, as in the templates of COMCTL32 */
const MARGIN = 7, BUTTON_WIDTH = 50, BUTTON_HEIGHT = 14, GAP = 4, TAB_HEIGHT = 14, TAB_BORDER = 4;

export interface PageTemplate { address: number; width: number; height: number; title: string }
export interface Item { id: number; className: string; text: string; style: number; x: number; y: number; cx: number; cy: number }
export interface SheetLayout { template: number; pageX: number; pageY: number; width: number; height: number; items: Item[] }

function resourceAt(emu: Emulator, instance: number, id: number | string): { address: number; size: number } | null {
  const entry = findResourceForModule(emu, instance, RT_DIALOG, id);
  return entry && { address: entry.imageBase + entry.dataRva, size: entry.dataSize };
}

/** Copy the template of a page, changed into a child without a frame of its own */
export function preparePage(emu: Emulator, page: number, wide: boolean): PageTemplate | null {
  const { memory } = emu, name = memory.readU32(page + PSP.template);
  const source = memory.readU32(page + PSP.flags) & PSP_DLGINDIRECT
    ? { address: name, size: MAX_TEMPLATE }
    : resourceAt(emu, memory.readU32(page + PSP.instance), name < 0x10000 ? name : wide ? memory.readUTF16String(name) : memory.readCString(name));
  if (!source?.address) return null;
  const address = emu.allocHeap(source.size + 4);
  for (let i = 0; i < source.size; i++) memory.writeU8(address + i, memory.readU8(source.address + i));

  const extended = memory.readU16(address) === 1 && memory.readU16(address + 2) === 0xFFFF;
  const style = address + (extended ? 12 : 0), size = address + (extended ? 22 : 14);
  const removed = WS_POPUP | WS_DISABLED | WS_VISIBLE | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | DS_MODALFRAME;
  memory.writeU32(style, ((memory.readU32(style) & ~removed) | WS_CHILD | DS_CONTROL) >>> 0);

  let at = size + 4;
  for (let field = 0; field < 2; field++) { // menu and class: nothing, a number or a string
    const first = memory.readU16(at);
    at += first === 0xFFFF ? 4 : (first ? memory.readUTF16String(at).length : 0) * 2 + 2;
  }
  return { address, width: memory.readU16(size), height: memory.readU16(size + 2), title: memory.readUTF16String(at) };
}

/** Put a dialog template into the memory of the program */
export function writeTemplate(emu: Emulator, title: string, width: number, height: number, items: Item[], x = 0, y = 0): number {
  const words: number[] = [];
  const long = (value: number) => words.push(value & 0xFFFF, value >>> 16);
  const text = (value: string) => { for (const char of value) words.push(char.charCodeAt(0)); words.push(0); };
  long((WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT) >>> 0);
  long(0);
  words.push(items.length, x, y, width, height, 0, 0);
  text(title);
  words.push(8);
  text('MS Shell Dlg');
  for (const item of items) {
    if (words.length & 1) words.push(0);
    long((item.style | WS_CHILD) >>> 0);
    long(0);
    words.push(item.x, item.y, item.cx, item.cy, item.id);
    text(item.className);
    text(item.text);
    words.push(0);
  }
  const address = emu.allocHeap(words.length * 2);
  words.forEach((word, i) => emu.memory.writeU16(address + i * 2, word));
  return address;
}

export interface SheetOptions { title: string; wizard: boolean; help: boolean; apply: boolean; width: number; height: number }

/** Dialog template of the window around the pages */
export function layoutSheet(emu: Emulator, { title, wizard, help, apply, width, height }: SheetOptions): SheetLayout {
  const button = (id: number, text: string, x: number, y: number, style = WS_VISIBLE): Item =>
    ({ id, text, x, y, cx: BUTTON_WIDTH, cy: BUTTON_HEIGHT, className: 'BUTTON', style: style | WS_TABSTOP });
  const frame = wizard ? { x: 0, y: 0 } : { x: TAB_BORDER, y: TAB_BORDER + TAB_HEIGHT };
  const innerWidth = Math.max(width + 2 * frame.x, 4 * BUTTON_WIDTH + 3 * GAP);
  const innerHeight = height + frame.y + frame.x;
  const bottom = MARGIN + innerHeight + MARGIN, items: Item[] = [];
  const buttonsY = wizard ? bottom + MARGIN : bottom;
  let right = MARGIN + innerWidth;
  const place = (id: number, text: string, style = WS_VISIBLE, gap = GAP) => {
    items.push(button(id, text, right - BUTTON_WIDTH, buttonsY, style));
    right -= BUTTON_WIDTH + gap;
  };
  if (help) place(IDHELP, 'Help');
  if (wizard) {
    place(IDCANCEL, 'Cancel', WS_VISIBLE, MARGIN);
    items.push(button(IDC_FINISH, 'Finish', right - BUTTON_WIDTH, buttonsY, 0));
    place(IDC_NEXT, '&Next >', WS_VISIBLE | BS_DEFPUSHBUTTON, 0);
    place(IDC_BACK, '< &Back');
    items.push({ id: IDC_LINE, className: 'STATIC', text: '', style: WS_VISIBLE | SS_SUNKEN, x: MARGIN, y: bottom, cx: innerWidth, cy: 1 });
  } else {
    if (apply) place(IDC_APPLY, '&Apply', WS_VISIBLE | WS_DISABLED);
    place(IDCANCEL, 'Cancel');
    place(IDOK, 'OK', WS_VISIBLE | BS_DEFPUSHBUTTON);
    items.push({ id: IDC_TABS, className: 'SysTabControl32', text: '', style: WS_VISIBLE | WS_TABSTOP, x: MARGIN, y: MARGIN, cx: innerWidth, cy: innerHeight });
  }
  const size = { width: innerWidth + 2 * MARGIN, height: buttonsY + BUTTON_HEIGHT + MARGIN };
  const template = writeTemplate(emu, title, size.width, size.height, items);
  return { template, items, ...size, pageX: MARGIN + frame.x, pageY: MARGIN + frame.y };
}
