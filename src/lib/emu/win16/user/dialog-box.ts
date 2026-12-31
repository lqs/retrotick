import { invalidate } from '../../update-area';
import type { DialogControlInfo, Emulator, Win16Module } from '../../emulator';
import { findNamedResource } from '../../ne-resources';
import { TILE_SIZE } from '../../ne-selectors';
import { getNonClientMetrics } from '../../win32/user32/_helpers';
import { nextTabStop } from '../../win32/user32/dialog-keys';
import { dialogPlace, templatePos } from '../../win32/user32/dialog-place';
import { translateMessage } from '../../win32/user32/translate-message';
import type { WindowInfo } from '../../win32/user32/types';
import { COLOR_BTNFACE, WM_INITDIALOG, WS_CHILD, WS_VISIBLE } from '../../win32/types';
import { defaultDialogMessage, dispatchToDialog } from './dialog-messages';
import { handleDialogKey, runModalDialog16 } from './modal-dialog';

// Win16 USER module — dialog boxes, modal and modeless

const RT_DIALOG = 5;
/** Width and height of the characters of the system font, which dialogs without a font of their own use */
const SYSTEM_FONT_SIZE: readonly [number, number] = [8, 16];
/** The same for the sizes of MS Sans Serif, in points */
const FONT_SIZES = new Map<number, readonly [number, number]>([[8, [6, 13]], [10, [8, 16]], [12, [9, 20]], [14, [11, 24]]]);
const DS_SETFONT = 0x40, PIXELS_PER_POINT = 96 / 72, WIDTH_OF_HEIGHT = 0.46;
/** The units of dialogs with a font; the others have those of the system font */
const unitsOf = new WeakMap<WindowInfo, readonly [number, number]>();
const SS_TYPEMASK = 0x1F, SS_ICON = 0x03, ICON_SIZE = 32;
const FAILED = 0xFFFF;

// Win16 dialog class codes
const DLG_CLASS_BUTTON = 0x80;
const DLG_CLASS_EDIT = 0x81;
const DLG_CLASS_STATIC = 0x82;
const DLG_CLASS_LISTBOX = 0x83;
const DLG_CLASS_SCROLLBAR = 0x84;
const DLG_CLASS_COMBOBOX = 0x85;

const classNames: Record<number, string> = {
  [DLG_CLASS_BUTTON]: 'BUTTON',
  [DLG_CLASS_EDIT]: 'EDIT',
  [DLG_CLASS_STATIC]: 'STATIC',
  [DLG_CLASS_LISTBOX]: 'LISTBOX',
  [DLG_CLASS_SCROLLBAR]: 'SCROLLBAR',
  [DLG_CLASS_COMBOBOX]: 'COMBOBOX',
};

function parseWin16DialogTemplate(data: Uint8Array): {
  style: number; nItems: number; x: number; y: number; cx: number; cy: number;
  title: string; fontSize: number; controls: DialogControlInfo[];
} | null {
  if (data.length < 13) return null;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const style = dv.getUint32(0, true);
  const nItems = data[4];
  const x = dv.getUint16(5, true);
  const y = dv.getUint16(7, true);
  const cx = dv.getUint16(9, true);
  const cy = dv.getUint16(11, true);
  let off = 13;

  // Menu: 0 = none, else string or ordinal
  if (data[off] === 0) off++;
  else { while (off < data.length && data[off] !== 0) off++; off++; }

  // Class: 0 = default
  if (data[off] === 0) off++;
  else { while (off < data.length && data[off] !== 0) off++; off++; }

  // Title
  let title = '';
  while (off < data.length && data[off] !== 0) { title += String.fromCharCode(data[off]); off++; }
  off++; // skip null terminator

  // Font (if DS_SETFONT = 0x40 in style)
  let fontSize = 0; // none
  if (style & DS_SETFONT) {
    fontSize = dv.getUint16(off, true);
    off += 2;
    while (off < data.length && data[off] !== 0) off++; off++; // font name
  }

  const controls: DialogControlInfo[] = [];
  for (let i = 0; i < nItems && off + 9 < data.length; i++) {
    const cx2 = dv.getUint16(off, true);
    const cy2 = dv.getUint16(off + 2, true);
    const cw = dv.getUint16(off + 4, true);
    const ch = dv.getUint16(off + 6, true);
    const id = dv.getUint16(off + 8, true);
    const cstyle = dv.getUint32(off + 10, true);
    off += 14;

    // Class
    let className: string;
    if (data[off] >= 0x80 && data[off] <= 0x85) {
      className = classNames[data[off]] || 'STATIC';
      off++;
    } else {
      className = '';
      while (off < data.length && data[off] !== 0) { className += String.fromCharCode(data[off]); off++; }
      off++;
    }

    // Text
    let text = '';
    if (data[off] === 0xFF) {
      // Resource ID reference
      off++;
      const resId = dv.getUint16(off, true);
      text = `#${resId}`;
      off += 2;
    } else {
      while (off < data.length && data[off] !== 0) { text += String.fromCharCode(data[off]); off++; }
      off++;
    }

    // Extra byte count
    if (off < data.length) off += data[off] + 1;
    else off++;

    controls.push({ id, className, text, style: cstyle, x: cx2, y: cy2, width: cw, height: ch });
  }

  return { style, nItems, x, y, cx, cy, title, fontSize, controls };
}

/** Pixels in a dialog unit, across and down */
function dialogUnits(points: number): readonly [number, number] {
  const height = points * PIXELS_PER_POINT, [x, y] = points ? FONT_SIZES.get(points) ?? [Math.round(height * WIDTH_OF_HEIGHT), Math.round(height)] : SYSTEM_FONT_SIZE;
  return [x / 4, y / 8];
}

type Template = NonNullable<ReturnType<typeof parseWin16DialogTemplate>>;

function fromResource(emu: Emulator, instance: number, name: number): Template | null {
  const found = findNamedResource(emu, instance, RT_DIALOG, name);
  if (!found) console.warn(`[WIN16] Dialog template ${name >>> 16 ? emu.memory.readCString(name) : name} not found`);
  return found && parseWin16DialogTemplate(new Uint8Array(found.file, found.entry.fileOffset, found.entry.length));
}

const fromMemory = (emu: Emulator, at: number): Template | null =>
  parseWin16DialogTemplate(emu.memory.slice(at, TILE_SIZE - (at & 0xFFFF)).slice());

/** Make the window of a dialog and its controls */
function createWindows(emu: Emulator, template: Template, parent: number, dlgProc: number): WindowInfo {
  const make = (wnd: Partial<WindowInfo>): WindowInfo => {
    const whole = { win16: true, exStyle: 0, hMenu: 0, children: new Map(), childList: [], ...wnd } as WindowInfo;
    whole.hwnd = emu.handles.alloc('window', whole);
    return whole;
  };
  const describe = (className: string, wndProc = 0, hbrBackground = 0) =>
    ({ className, wndProc, style: 0, hbrBackground, hIcon: 0, hCursor: 0, cbClsExtra: 0, cbWndExtra: 0, hInstance: 0, menuName: 0 });
  const [unitX, unitY] = dialogUnits(template.fontSize);
  const { style } = template, { bw, captionH } = getNonClientMetrics(style, false, true);
  const width = Math.round(template.cx * unitX) + 2 * bw, height = Math.round(template.cy * unitY) + 2 * bw + captionH;
  const [left, top] = [[template.x, unitX], [template.y, unitY]].map(([value, unit]) => templatePos(value << 16 >> 16, units => Math.round(units * unit)));
  const dialog = make({
    classInfo: describe('#32770', dlgProc, COLOR_BTNFACE + 1), title: template.title, style,
    ...dialogPlace(emu, parent, style, left, top, width, height), width, height,
    parent, wndProc: dlgProc, dlgProc, visible: false, extraBytes: new Uint8Array(40),
  });
  unitsOf.set(dialog, [unitX, unitY]);
  if (style & WS_CHILD) emu.handles.get<WindowInfo>(parent)?.childList?.push(dialog.hwnd);
  for (const control of template.controls) {
    const isIcon = control.className === 'STATIC' && (control.style & SS_TYPEMASK) === SS_ICON;
    const id = isIcon && control.text.startsWith('#') ? parseInt(control.text.slice(1), 10) : 0, hImage = id ? emu.loadIconResource(id) : undefined;
    let width = Math.round(control.width * unitX), height = Math.round(control.height * unitY);
    if (isIcon && !width && !height) {
      const icon = hImage ? emu.handles.get<{ width?: number; height?: number }>(hImage) : null;
      width = icon?.width ?? ICON_SIZE;
      height = icon?.height ?? ICON_SIZE;
    }
    // A program may have a class of its own for a control
    const known = emu.windowClasses.get(control.className.toUpperCase());
    const child = make({
      classInfo: known ?? describe(control.className), title: control.text, style: control.style,
      x: Math.round(control.x * unitX), y: Math.round(control.y * unitY), width, height,
      parent: dialog.hwnd, wndProc: known?.wndProc ?? 0, rawWndProc: known?.rawWndProc, controlId: control.id, visible: (control.style & WS_VISIBLE) !== 0,
      extraBytes: new Uint8Array(known?.cbWndExtra ?? 0), hImage,
    });
    dialog.children!.set(control.id, child.hwnd);
    dialog.childList!.push(child.hwnd);
  }
  return dialog;
}

function dialogBox(emu: Emulator, template: Template | null, parent: number, dlgProc: number, parameter = 0): number | undefined {
  return template ? runModalDialog16(emu, createWindows(emu, template, parent, dlgProc), parameter) : FAILED;
}

function createDialog(emu: Emulator, template: Template | null, parent: number, dlgProc: number, parameter = 0): number {
  if (!template) return 0;
  const dialog = createWindows(emu, template, parent, dlgProc);
  if (dlgProc) emu.callWndProc16(dlgProc, dialog.hwnd, WM_INITDIALOG, nextTabStop(emu, dialog.hwnd, 0, false), parameter);
  if (template.style & WS_VISIBLE) {
    dialog.visible = true;
    invalidate(dialog, null, true);
    emu.notifyControlOverlays();
  }
  return emu.handles.getType(dialog.hwnd) === 'window' ? dialog.hwnd : 0;
}

export function registerWin16DialogBoxes(emu: Emulator, user: Win16Module): void {
  user.register('DialogBox', 12, () => { // (instance, template, parent, procedure)
    const [instance, name, parent, proc] = emu.readPascalArgs16([2, 4, 2, 4]);
    return dialogBox(emu, fromResource(emu, instance, name), parent, proc);
  }, 87);
  user.register('DialogBoxParam', 16, () => {
    const [instance, name, parent, proc, parameter] = emu.readPascalArgs16([2, 4, 2, 4, 4]);
    return dialogBox(emu, fromResource(emu, instance, name), parent, proc, parameter);
  }, 239);
  // Here the template is given by the handle of the block it is in
  user.register('DialogBoxIndirect', 10, () => {
    const [, block, parent, proc] = emu.readPascalArgs16([2, 2, 2, 4]);
    return dialogBox(emu, fromMemory(emu, block * TILE_SIZE), parent, proc);
  }, 218);
  user.register('DialogBoxIndirectParam', 14, () => {
    const [, block, parent, proc, parameter] = emu.readPascalArgs16([2, 2, 2, 4, 4]);
    return dialogBox(emu, fromMemory(emu, block * TILE_SIZE), parent, proc, parameter);
  }, 240);

  user.register('CreateDialog', 12, () => {
    const [instance, name, parent, proc] = emu.readPascalArgs16([2, 4, 2, 4]);
    return createDialog(emu, fromResource(emu, instance, name), parent, proc);
  }, 89);
  user.register('CreateDialogParam', 16, () => {
    const [instance, name, parent, proc, parameter] = emu.readPascalArgs16([2, 4, 2, 4, 4]);
    return createDialog(emu, fromResource(emu, instance, name), parent, proc, parameter);
  }, 241);
  user.register('CreateDialogIndirect', 12, () => {
    const [, template, parent, proc] = emu.readPascalArgs16([2, 4, 2, 4]);
    return createDialog(emu, fromMemory(emu, template), parent, proc);
  }, 219);
  user.register('CreateDialogIndirectParam', 16, () => {
    const [, template, parent, proc, parameter] = emu.readPascalArgs16([2, 4, 2, 4, 4]);
    return createDialog(emu, fromMemory(emu, template), parent, proc, parameter);
  }, 242);

  user.register('IsDialogMessage', 6, () => { // (dialog, message)
    const [hDlg, at] = emu.readPascalArgs16([2, 4]), dialog = emu.handles.get<WindowInfo>(hDlg), { memory } = emu;
    const [hwnd, message, wParam] = [0, 2, 4].map(offset => memory.readU16(at + offset)), lParam = memory.readU32(at + 6);
    const target = emu.handles.get<WindowInfo>(hwnd);
    if (!dialog || !target || (target !== dialog && target.parent !== hDlg)) return 0;
    if (handleDialogKey(emu, dialog, { hwnd, message, wParam, lParam })) return 1;
    translateMessage(emu, hwnd, message, wParam, lParam);
    if (target.wndProc === dialog.wndProc) dispatchToDialog(emu, target, hwnd, message, wParam, lParam);
    else if (target.wndProc) emu.callWndProc16(target.wndProc, hwnd, message, wParam, lParam);
    return 1;
  }, 90);

  user.register('DefDlgProc', 10, () => {
    const [hwnd, message, wParam] = emu.readPascalArgs16([2, 2, 2, 4]);
    return defaultDialogMessage(emu, hwnd, message, wParam);
  }, 308);

  user.register('MapDialogRect', 6, () => { // (dialog, rectangle)
    const [hDlg, at] = emu.readPascalArgs16([2, 4]), [unitX, unitY] = unitsOf.get(emu.handles.get<WindowInfo>(hDlg)!) ?? dialogUnits(0);
    [unitX, unitY, unitX, unitY].forEach((unit, i) => emu.memory.writeU16(at + i * 2, Math.round(emu.memory.readI16(at + i * 2) * unit) & 0xFFFF));
    return 1;
  }, 103);
}
