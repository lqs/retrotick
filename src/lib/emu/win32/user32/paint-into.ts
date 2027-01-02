import type { Emulator } from '../../emulator';
import { withScratch } from '../gdi32/metafile/format';
import { DT_CENTER, DT_EXPANDTABS, DT_RIGHT, DT_WORDBREAK, SIZEOF_RECT } from '../types';
import { clientSize } from './_helpers';
import { colorMessage } from './control-colors';
import { drawText } from './draw-text';
import { linesOf, type TextLine } from './edit-positions';
import type { WindowInfo } from './types';

const SS_TYPEMASK = 0x1F, SS_CENTER = 1, SS_RIGHT = 2;
const TM_HEIGHT = 0, SIZEOF_TEXTMETRICW = 60;

const classOf = (wnd: WindowInfo): string => (wnd.classInfo.baseClassName ?? wnd.classInfo.className).toUpperCase();
const gdi = (emu: Emulator, name: string, ...args: number[]): number => emu.callApi(`GDI32.DLL:${name}`, ...args);

/** Controls whose text can be drawn on a picture of the program; the others only show on the page */
export const canPaintInto = (wnd: WindowInfo): boolean =>
  classOf(wnd) === 'EDIT' || (classOf(wnd) === 'STATIC' && (wnd.style & SS_TYPEMASK) <= SS_RIGHT);

/** The lines of an edit control; without a field of the page they are not broken */
function editLines(emu: Emulator, wnd: WindowInfo, hdc: number): TextLine[] {
  if (wnd.domInput) return linesOf(wnd.domInput);
  const height = withScratch(emu, SIZEOF_TEXTMETRICW, at => { gdi(emu, 'GetTextMetricsW', hdc, at); return emu.memory.readI32(at + TM_HEIGHT); });
  return (wnd.title ?? '').split(/\r?\n/).map((text, i) => ({ text, x: 0, y: i * height }));
}

function drawEdit(emu: Emulator, wnd: WindowInfo, hdc: number): void {
  for (const { text, x, y } of editLines(emu, wnd, hdc)) {
    if (!text) continue;
    withScratch(emu, (text.length + 1) * 2, at => {
      emu.memory.writeUTF16String(at, text);
      gdi(emu, 'TextOutW', hdc, x, y, at, text.length);
    });
  }
}

function drawStatic(emu: Emulator, wnd: WindowInfo, hdc: number): void {
  const { cw, ch } = clientSize(wnd), type = wnd.style & SS_TYPEMASK;
  withScratch(emu, SIZEOF_RECT, at => {
    [0, 0, cw, ch].forEach((edge, i) => emu.memory.writeU32(at + i * 4, edge));
    drawText(emu, hdc, wnd.title ?? '', at, DT_EXPANDTABS | DT_WORDBREAK | (type === SS_CENTER ? DT_CENTER : type === SS_RIGHT ? DT_RIGHT : 0));
  });
}

/** WM_PAINT and WM_PRINTCLIENT with a device context: the control draws its text there, in the colors that its parent chooses */
export function paintInto(emu: Emulator, wnd: WindowInfo, hdc: number): number | undefined {
  const parent = emu.handles.get<WindowInfo>(wnd.parent), saved = gdi(emu, 'SaveDC', hdc);
  if (wnd.hFont) gdi(emu, 'SelectObject', hdc, wnd.hFont);
  const draw = (): number => {
    if (classOf(wnd) === 'EDIT') drawEdit(emu, wnd, hdc); else drawStatic(emu, wnd, hdc);
    gdi(emu, 'RestoreDC', hdc, saved);
    return 0;
  };
  return parent?.wndProc ? emu.tailCallWndProc(parent.wndProc, parent.hwnd, colorMessage(wnd), hdc, wnd.hwnd, draw) : draw();
}
