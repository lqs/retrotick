import type { Emulator } from '../../emulator';
import { WM_DRAWITEM, WM_MEASUREITEM } from '../types';
import { sendTo } from './mdi-client';
import type { WindowInfo } from './types';

// List boxes whose items the program draws, onto a canvas in the page that is as high as all of them

/** Sent by the page to a list box: its items have to be drawn. Not a message of Windows */
export const LB_DRAWITEMS = 0x01FF;
const LBS_OWNERDRAWFIXED = 0x10, LBS_OWNERDRAWVARIABLE = 0x20;
const ODT_LISTBOX = 2, ODA_DRAWENTIRE = 1, ODS_SELECTED = 1;
const SIZEOF_MEASUREITEMSTRUCT = 24, MEASURED_HEIGHT = 16, SIZEOF_DRAWITEMSTRUCT = 48;
const DEFAULT_HEIGHT = 16;

export const isOwnerDrawnList = (style: number): boolean => !!(style & (LBS_OWNERDRAWFIXED | LBS_OWNERDRAWVARIABLE));

/** Height of the items of a list box; all have the same */
export function listItemHeight(emu: Emulator, wnd: WindowInfo): number {
  if (!isOwnerDrawnList(wnd.style)) return DEFAULT_HEIGHT;
  if (!wnd.listRowHeight) {
    wnd.listRowHeight = DEFAULT_HEIGHT;
    const about = emu.allocHeap(SIZEOF_MEASUREITEMSTRUCT);
    [ODT_LISTBOX, wnd.controlId ?? 0, 0, wnd.width, DEFAULT_HEIGHT, wnd.lbItemData?.[0] ?? 0].forEach((value, i) => emu.memory.writeU32(about + i * 4, value));
    sendTo(emu, wnd.parent, WM_MEASUREITEM, wnd.controlId ?? 0, about);
    wnd.listRowHeight = emu.memory.readU32(about + MEASURED_HEIGHT) || DEFAULT_HEIGHT;
    emu.heapAllocSizes.delete(about);
  }
  return wnd.listRowHeight;
}

export function drawListItems(emu: Emulator, wnd: WindowInfo): number {
  const canvas = wnd.domCanvas, height = listItemHeight(emu, wnd), count = wnd.lbItems?.length ?? 0;
  if (!canvas) return 0;
  if (canvas.height !== Math.max(1, count * height)) { // measured only now
    emu.notifyControlOverlays();
    return 0;
  }
  const hdc = emu.getWindowDC(wnd.hwnd), dc = emu.getDC(hdc);
  if (!dc) return 0;
  dc.ctx.fillStyle = '#FFF';
  dc.ctx.fillRect(0, 0, canvas.width, canvas.height);
  const about = emu.allocHeap(SIZEOF_DRAWITEMSTRUCT);
  for (let i = 0; i < count; i++) {
    if (wnd.hFont) emu.callApi('GDI32.DLL:SelectObject', hdc, wnd.hFont);
    const selected = wnd.lbSelectedIndex === i || !!wnd.lbSelectedIndices?.has(i);
    [ODT_LISTBOX, wnd.controlId ?? 0, i, ODA_DRAWENTIRE, selected ? ODS_SELECTED : 0, wnd.hwnd, hdc,
      0, i * height, canvas.width, (i + 1) * height, wnd.lbItemData?.[i] ?? 0]
      .forEach((value, n) => emu.memory.writeU32(about + n * 4, value >>> 0));
    sendTo(emu, wnd.parent, WM_DRAWITEM, wnd.controlId ?? 0, about);
  }
  emu.heapAllocSizes.delete(about);
  emu.syncDCToCanvas(hdc);
  return 0;
}
