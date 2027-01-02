import type { Emulator } from '../../emulator';
import { invalidate } from '../../update-area';
import { COLOR_BTNFACE, COLOR_BTNTEXT, SIZEOF_RECT, WM_DRAWITEM, WM_ERASEBKGND, WM_PAINT, WM_SIZE } from '../types';
import { clientSize } from './_helpers';
import { BDR_RAISEDINNER, BDR_SUNKENOUTER, BF_RECT, drawEdge, sysColorCss } from './draw-edge';
import { sendTo } from './mdi-client';
import type { WindowInfo } from './types';
import { startPaint } from './update-region';

const SB_SETTEXTA = 0x0401, SB_GETTEXTA = 0x0402, SB_GETTEXTLENGTHA = 0x0403, SB_SETPARTS = 0x0404, SB_GETPARTS = 0x0406;
const SB_GETBORDERS = 0x0407, SB_SETMINHEIGHT = 0x0408, SB_SIMPLE = 0x0409, SB_GETRECT = 0x040A, SB_SETTEXTW = 0x040B;
const SB_GETTEXTLENGTHW = 0x040C, SB_GETTEXTW = 0x040D, SB_ISSIMPLE = 0x040E;
const SBT_NOBORDERS = 0x0100, SBT_POPOUT = 0x0200, SBT_OWNERDRAW = 0x1000;
const CCS_NORESIZE = 0x04, CCS_NOPARENTALIGN = 0x08;
const BORDER_Y = 2, PART_GAP = 2, DEFAULT_HEIGHT = 20, SIZEOF_DRAWITEMSTRUCT = 48, ODA_DRAWENTIRE = 1;
const FONT = '11px "Tahoma", "MS Sans Serif", sans-serif';

export const isStatusBar = (wnd: WindowInfo): boolean =>
  /^msctls_statusbar32$/i.test(wnd.classInfo.baseClassName ?? wnd.classInfo.className);

/** Whether the program draws a part of the bar by itself, so that the bar is painted like any window */
export const isPaintedStatusBar = (wnd: WindowInfo): boolean => !!wnd.statusTypes?.some(type => type & SBT_OWNERDRAW);

/** Number of the part that is shown alone in simple mode */
const SIMPLE_PART = 255;

/** The title of the window is the text of its first part */
export const statusTexts = (wnd: WindowInfo): string[] =>
  (wnd.statusSimple !== undefined ? [wnd.statusSimple] : (wnd.statusParts ?? [-1]).map((_, i) => wnd.statusTexts?.[i] ?? (i ? '' : wnd.title)));
export const statusEdges = (wnd: WindowInfo): number[] => (wnd.statusSimple !== undefined || !wnd.statusParts?.length ? [-1] : wnd.statusParts);

/** Status bars place themselves at the bottom of their parent */
export function placeStatusBar(emu: Emulator, wnd: WindowInfo): void {
  const parent = emu.handles.get<WindowInfo>(wnd.parent);
  if (!parent || wnd.style & CCS_NORESIZE) return;
  const { cw, ch } = clientSize(parent);
  wnd.height = wnd.statusMinHeight ? wnd.statusMinHeight + 2 * BORDER_Y : wnd.height || DEFAULT_HEIGHT;
  if (!(wnd.style & CCS_NOPARENTALIGN)) Object.assign(wnd, { x: 0, y: ch - wnd.height, width: cw });
  invalidate(wnd);
}

function partRect(wnd: WindowInfo, part: number): [number, number, number, number] {
  const edges = statusEdges(wnd), right = edges[part];
  const left = part ? edges[part - 1] + PART_GAP : 0;
  return [left, BORDER_Y, right === -1 ? wnd.width : right, wnd.height];
}

function paint(emu: Emulator, hwnd: number, wnd: WindowInfo, hdc: number): number {
  const dc = emu.getDC(hdc);
  if (dc) {
    dc.ctx.fillStyle = sysColorCss(COLOR_BTNFACE);
    dc.ctx.fillRect(0, 0, wnd.width, wnd.height);
    const about = emu.allocHeap(SIZEOF_DRAWITEMSTRUCT);
    const texts = statusTexts(wnd);
    statusEdges(wnd).forEach((_, part) => {
      const type = wnd.statusTypes?.[part] ?? 0;
      let [left, top, right, bottom] = partRect(wnd, part);
      if (!(type & SBT_NOBORDERS)) {
        const edge = type & SBT_POPOUT ? BDR_RAISEDINNER : BDR_SUNKENOUTER;
        ({ left, top, right, bottom } = drawEdge(dc.ctx, { left, top, right, bottom }, edge, BF_RECT));
      }
      if (type & SBT_OWNERDRAW) {
        [0, wnd.controlId ?? 0, part, ODA_DRAWENTIRE, 0, hwnd, hdc, left, top, right, bottom, wnd.statusData?.[part] ?? 0]
          .forEach((value, i) => emu.memory.writeU32(about + i * 4, value));
        sendTo(emu, wnd.parent, WM_DRAWITEM, wnd.controlId ?? 0, about);
        return;
      }
      dc.ctx.save();
      dc.ctx.beginPath();
      dc.ctx.rect(left, top, right - left, bottom - top);
      dc.ctx.clip();
      dc.ctx.font = FONT;
      dc.ctx.textAlign = 'left';
      dc.ctx.textBaseline = 'middle';
      dc.ctx.fillStyle = sysColorCss(COLOR_BTNTEXT);
      dc.ctx.fillText(texts[part] ?? '', left + 2, (top + bottom) / 2);
      dc.ctx.restore();
    });
    emu.heapAllocSizes.delete(about);
    emu.syncDCToCanvas(hdc);
  }
  if (hdc) emu.endPaint(hwnd, hdc);
  return 0;
}

/** Messages to a status bar; null for those of every window */
export function statusBarMessage(emu: Emulator, hwnd: number, wnd: WindowInfo, message: number, wParam: number, lParam: number): number | undefined | null {
  const { memory } = emu, part = wParam & 0xFF, text = wnd.statusTexts?.[part] ?? (part ? '' : wnd.title);
  switch (message) {
    case WM_SIZE:
      placeStatusBar(emu, wnd);
      return 0;
    case WM_ERASEBKGND: return 1;
    case WM_PAINT: return startPaint(emu, hwnd, hdc => paint(emu, hwnd, wnd, hdc));
    case SB_SETPARTS:
      wnd.statusParts = Array.from({ length: wParam }, (_, i) => memory.readI32(lParam + i * 4));
      wnd.statusTexts ??= [];
      break;
    case SB_SETTEXTA:
    case SB_SETTEXTW: {
      const type = wParam & 0xFF00;
      if (part === SIMPLE_PART) {
        const simple = !lParam ? '' : message === SB_SETTEXTW ? memory.readUTF16String(lParam) : memory.readCString(lParam);
        if (wnd.statusSimple === undefined) wnd.statusSimpleText = simple; else wnd.statusSimple = simple;
        break;
      }
      (wnd.statusTypes ??= [])[part] = type;
      (wnd.statusData ??= [])[part] = lParam;
      (wnd.statusTexts ??= [])[part] = !lParam || type & SBT_OWNERDRAW ? ''
        : message === SB_SETTEXTW ? memory.readUTF16String(lParam) : memory.readCString(lParam);
      break;
    }
    case SB_GETTEXTA:
    case SB_GETTEXTW:
      if (lParam) if (message === SB_GETTEXTW) memory.writeUTF16String(lParam, text); else memory.writeCString(lParam, text);
      return (wnd.statusTypes?.[part] ?? 0) << 16 | text.length;
    case SB_GETTEXTLENGTHA:
    case SB_GETTEXTLENGTHW:
      return (wnd.statusTypes?.[part] ?? 0) << 16 | text.length;
    case SB_GETPARTS: {
      const edges = wnd.statusParts ?? [-1];
      if (lParam) edges.slice(0, wParam).forEach((edge, i) => memory.writeU32(lParam + i * 4, edge));
      return edges.length;
    }
    case SB_GETBORDERS:
      [0, BORDER_Y, PART_GAP].forEach((value, i) => memory.writeU32(lParam + i * 4, value));
      return 1;
    case SB_SETMINHEIGHT:
      wnd.statusMinHeight = wParam;
      return 0;
    case SB_GETRECT:
      if (part >= (wnd.statusParts?.length ?? 1)) return 0;
      partRect(wnd, part).forEach((value, i) => { if (i * 4 < SIZEOF_RECT) memory.writeU32(lParam + i * 4, value); });
      return 1;
    case SB_SIMPLE:
      if (!!wParam === (wnd.statusSimple !== undefined)) return 1;
      if (wParam) wnd.statusSimple = wnd.statusSimpleText ?? '';
      else { wnd.statusSimpleText = wnd.statusSimple; wnd.statusSimple = undefined; }
      break;
    case SB_ISSIMPLE: return Number(wnd.statusSimple !== undefined);
    default: return null;
  }
  invalidate(wnd);
  emu.notifyControlOverlays();
  return 1;
}
