import type { Emulator } from '../../emulator';

import type { WinMsg } from '../../emulator';
import { SCROLL_BAR_SIZE, windowBars } from './scroll-bars';
import type { WindowInfo } from './types';
import { WS_CAPTION, WS_DLGFRAME, WS_BORDER, WS_THICKFRAME, WS_CHILD, WM_GETMINMAXINFO } from '../types';

// Helper: write a WinMsg into a MSG struct at pMsg, filling pt from lParam for mouse messages
export function writeMsgStruct(emu: Emulator, pMsg: number, msg: WinMsg): void {
  emu.memory.writeU32(pMsg, msg.hwnd);
  emu.memory.writeU32(pMsg + 4, msg.message);
  emu.memory.writeU32(pMsg + 8, msg.wParam);
  emu.memory.writeU32(pMsg + 12, msg.lParam);
  emu.memory.writeU32(pMsg + 16, (Date.now() & 0xFFFFFFFF) >>> 0); // time
  // pt: for mouse messages (0x200..0x20d), convert client coords from lParam to screen coords
  if (msg.message >= 0x200 && msg.message <= 0x20d) {
    const clientX = (msg.lParam & 0xFFFF) << 16 >> 16;   // sign-extend
    const clientY = (msg.lParam >>> 16) << 16 >> 16;
    const origin = clientOrigin(emu, msg.hwnd ? emu.handles.get<WindowInfo>(msg.hwnd) : null);
    emu.memory.writeU32(pMsg + 20, ((origin.x + clientX) | 0) >>> 0);  // pt.x (screen)
    emu.memory.writeU32(pMsg + 24, ((origin.y + clientY) | 0) >>> 0);  // pt.y (screen)
  } else {
    emu.memory.writeU32(pMsg + 20, 0);
    emu.memory.writeU32(pMsg + 24, 0);
  }
}

// Compute client area from total window dimensions
export function getNonClientMetrics(style: number, hasMenu: boolean, win16 = false, shaped = false) {
  // A shaped (SetWindowRgn) window paints its own frame; it has no standard
  // non-client area — the whole window is client.
  if (shaped) return { bw: 0, captionH: 0, menuH: 0 };
  let bw = 0, captionH = 0, menuH = 0;
  if (win16) {
    // Windows 3.1: thinner chrome — 1px border, 20px caption, 20px menu
    if (style & (WS_THICKFRAME | WS_DLGFRAME | WS_BORDER)) bw = 1;
    if ((style & WS_CAPTION) === WS_CAPTION) captionH = 20;
    if (hasMenu) menuH = 20;
  } else {
    // Win32: standard metrics
    if (style & WS_THICKFRAME) bw = 4;        // SM_CXSIZEFRAME
    else if (style & WS_DLGFRAME) bw = 3;     // SM_CXFIXEDFRAME
    else if (style & WS_BORDER) bw = 1;       // SM_CXBORDER
    if ((style & WS_CAPTION) === WS_CAPTION) captionH = 18; // SM_CYCAPTION
    if (hasMenu) menuH = 19; // SM_CYMENU
  }
  return { bw, captionH, menuH };
}

/**
 * Send WM_GETMINMAXINFO to query min track size, then clamp w/h.
 * Updates wnd.minTrackWidth/minTrackHeight as a side effect.
 * Returns clamped { w, h }.
 */
export function clampToMinTrackSize(emu: Emulator, hwnd: number, wnd: WindowInfo, w: number, h: number): { w: number; h: number } {
  if (wnd.wndProc) {
    // MINMAXINFO is 40 bytes: 5 POINTs (ptReserved, ptMaxSize, ptMaxPosition, ptMinTrackSize, ptMaxTrackSize)
    const pInfo = emu.allocHeap(40);
    // Zero-init
    for (let i = 0; i < 40; i += 4) emu.memory.writeU32(pInfo + i, 0);
    emu.callWndProc(wnd.wndProc, hwnd, WM_GETMINMAXINFO, 0, pInfo);
    const minW = emu.memory.readU32(pInfo + 24); // ptMinTrackSize.x
    const minH = emu.memory.readU32(pInfo + 28); // ptMinTrackSize.y
    if (minW > 0) wnd.minTrackWidth = minW;
    if (minH > 0) wnd.minTrackHeight = minH;
    // no freeHeap — 40 bytes is negligible
  }
  const aw = (wnd.minTrackWidth && w < wnd.minTrackWidth) ? wnd.minTrackWidth : w;
  const ah = (wnd.minTrackHeight && h < wnd.minTrackHeight) ? wnd.minTrackHeight : h;
  if (aw !== w || ah !== h) {
    console.log(`[MinTrackSize] hwnd=0x${hwnd.toString(16)} clamped: ${w}x${h} -> ${aw}x${ah} (min=${wnd.minTrackWidth}x${wnd.minTrackHeight})`);
  }
  return { w: aw, h: ah };
}

export function getClientSize(style: number, hasMenu: boolean, totalW: number, totalH: number, win16 = false, shaped = false) {
  const { bw, captionH, menuH } = getNonClientMetrics(style, hasMenu, win16, shaped);
  return {
    cw: Math.max(1, totalW - 2 * bw),
    ch: Math.max(1, totalH - 2 * bw - captionH - menuH),
  };
}

/** Select a combo box item (-1 or undefined = none); the edit or static part shows its text */
export function selectComboItem(wnd: WindowInfo, index: number | undefined): void {
  wnd.cbSelectedIndex = index;
  wnd.title = wnd.cbItems?.[index ?? -1] ?? '';
}

/** Space between the edges of a window and its client area */
export function clientInset(wnd: WindowInfo): { x: number; y: number; right: number; bottom: number } {
  // Of a child window hMenu is its number
  const { bw, captionH, menuH } = getNonClientMetrics(wnd.style, !(wnd.style & WS_CHILD) && wnd.hMenu !== 0, wnd.win16, wnd.shaped);
  const bars = windowBars(wnd);
  return {
    x: bw, y: bw + captionH + menuH,
    right: bw + (bars.vertical ? SCROLL_BAR_SIZE : 0), bottom: bw + (bars.horizontal ? SCROLL_BAR_SIZE : 0),
  };
}

/** Height of a combo box while its list is closed */
export const COMBO_BOX_HEIGHT = 21;
const CBS_TYPE = 3, CBS_DROPDOWN = 2;

/** Height on the screen: that of a combo box includes the list only while it always shows */
export function shownHeight({ classInfo, style, height }: WindowInfo): number {
  const isDropDown = (classInfo?.baseClassName ?? classInfo?.className ?? '').toUpperCase() === 'COMBOBOX' && (style & CBS_TYPE) >= CBS_DROPDOWN;
  return isDropDown ? Math.min(height, COMBO_BOX_HEIGHT) : height;
}

export function clientSize(wnd: WindowInfo): { cw: number; ch: number } {
  const inset = clientInset(wnd);
  return { cw: Math.max(1, wnd.width - inset.x - inset.right), ch: Math.max(1, shownHeight(wnd) - inset.y - inset.bottom) };
}

/** Position of a window's client area on the screen */
export function clientOrigin(emu: Emulator, wnd: WindowInfo | null | undefined): { x: number; y: number } {
  if (!wnd) return { x: 0, y: 0 }; // desktop
  const parent = clientOrigin(emu, wnd.style & WS_CHILD && wnd.parent ? emu.handles.get<WindowInfo>(wnd.parent) : null);
  const inset = clientInset(wnd);
  return { x: parent.x + wnd.x + inset.x, y: parent.y + wnd.y + inset.y };
}

const BS_TYPEMASK = 0x0F, BS_GROUPBOX = 7, SS_NOTIFY = 0x100;

/** Group boxes and labels let the mouse through to what is behind them */
export function isTransparentToMouse({ classInfo, style }: WindowInfo): boolean {
  const name = (classInfo.baseClassName ?? classInfo.className).toUpperCase();
  return name === 'STATIC' ? !(style & SS_NOTIFY) : name === 'BUTTON' && (style & BS_TYPEMASK) === BS_GROUPBOX;
}

/** Whether a window has the screen for itself: in DirectDraw's exclusive mode, or without a frame over all of a display mode the program has set */
export function takesScreen(emu: Emulator, wnd: WindowInfo): boolean {
  if (wnd.fullscreen) return true;
  return emu.displayModeSet && wnd.visible && (wnd.style & WS_CAPTION) !== WS_CAPTION && wnd.width >= emu.screenWidth && wnd.height >= emu.screenHeight;
}
