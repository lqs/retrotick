import type { Emulator } from '../../emulator';

import type { WinMsg } from '../../emulator';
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

/** Position of a window's client area on the screen */
export function clientOrigin(emu: Emulator, wnd: WindowInfo | null | undefined): { x: number; y: number } {
  if (!wnd) return { x: 0, y: 0 }; // desktop
  if (wnd.style & WS_CHILD) {
    const parent = clientOrigin(emu, wnd.parent ? emu.handles.get<WindowInfo>(wnd.parent) : null);
    return { x: parent.x + wnd.x, y: parent.y + wnd.y };
  }
  const { cw, ch } = getClientSize(wnd.style, wnd.hMenu !== 0, wnd.width, wnd.height);
  const border = (wnd.width - cw) / 2;
  return { x: wnd.x + border, y: wnd.y + wnd.height - ch - border };
}
