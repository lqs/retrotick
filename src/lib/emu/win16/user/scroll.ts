import type { Emulator, Win16Module } from '../../emulator';
import type { WindowInfo } from '../../win32/user32/types';
import type { Win16UserHelpers } from './index';
import { dcGetImageData, dcPutImageData } from '../../emu-window';

// Win16 USER module — Scroll bars and scrolling

const s16 = (v: number): number => (v << 16) >> 16;

const WS_CHILD = 0x40000000;
const NULLREGION = 1;
const SIMPLEREGION = 2;

const SW_SCROLLCHILDREN = 0x0001;
const SW_INVALIDATE = 0x0002;
const SW_ERASE = 0x0004;

export function registerWin16UserScroll(emu: Emulator, user: Win16Module, h: Win16UserHelpers): void {
  const getBar = (hWnd: number, nBar: number, create: boolean) => {
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    if (!wnd) return undefined;
    if (!wnd.scrollInfo && create) {
      wnd.scrollInfo = [
        { min: 0, max: 100, pos: 0, page: 0 },
        { min: 0, max: 100, pos: 0, page: 0 },
      ];
    }
    const SB_CTL = 2; // scroll bar control: a single bar kept in slot 0
    return wnd.scrollInfo?.[nBar === SB_CTL ? 0 : nBar & 1];
  };

  const moveChildren = (wnd: WindowInfo, dx: number, dy: number): void => {
    for (const hChild of wnd.childList ?? []) {
      const child = emu.handles.get<WindowInfo>(hChild);
      if (!child || !(child.style & WS_CHILD)) continue;
      child.x += dx;
      child.y += dy;
    }
    emu.notifyControlOverlays();
  };

  // Ordinal 61: ScrollWindow(hWnd, dx, dy, lpRect, lpClipRect) — 14 bytes (2+2+2+4+4)
  // Invalid areas are tracked per window, so the repaint covers the scrolled content.
  user.register('ScrollWindow', 14, () => {
    const [hWnd, dx, dy, lpRect] = emu.readPascalArgs16([2, 2, 2, 4, 4]);
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    if (!wnd) return 0;
    if (!lpRect) moveChildren(wnd, s16(dx), s16(dy));
    wnd.needsPaint = true;
    wnd.needsErase = true;
    return 1;
  }, 61);

  // Ordinal 319: ScrollWindowEx(hWnd, dx, dy, lpScroll, lpClip, hrgnUpdate, lpUpdate, flags) — 22 bytes
  user.register('ScrollWindowEx', 22, () => {
    const [hWnd, dx, dy, , , , lpUpdate, flags] = emu.readPascalArgs16([2, 2, 2, 4, 4, 2, 4, 2]);
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    if (!wnd) return 0; // ERROR
    if (flags & SW_SCROLLCHILDREN) moveChildren(wnd, s16(dx), s16(dy));
    if (flags & SW_INVALIDATE) {
      wnd.needsPaint = true;
      if (flags & SW_ERASE) wnd.needsErase = true;
    }
    if (lpUpdate) h.writeRect(emu.resolveFarPtr(lpUpdate), 0, 0, wnd.width, wnd.height);
    return SIMPLEREGION;
  }, 319);

  // Ordinal 221: ScrollDC(hDC, dx, dy, lprcScroll, lprcClip, hrgnUpdate, lprcUpdate) — 20 bytes
  user.register('ScrollDC', 20, () => {
    const [hdc, dxRaw, dyRaw, lpScroll, lpClip, , lpUpdate] = emu.readPascalArgs16([2, 2, 2, 4, 4, 2, 4]);
    const dc = emu.getDC(hdc);
    if (!dc) return 0;
    const dx = s16(dxRaw), dy = s16(dyRaw);
    const full = { left: 0, top: 0, right: dc.canvas.width, bottom: dc.canvas.height };
    const clip = lpClip ? h.readRect(emu.resolveFarPtr(lpClip)) : full;
    const scroll = lpScroll ? h.readRect(emu.resolveFarPtr(lpScroll)) : clip;

    const left = Math.max(scroll.left + dx, clip.left), top = Math.max(scroll.top + dy, clip.top);
    const right = Math.min(scroll.right + dx, clip.right), bottom = Math.min(scroll.bottom + dy, clip.bottom);
    if (right > left && bottom > top) {
      dcPutImageData(dc, dcGetImageData(dc, left - dx, top - dy, right - left, bottom - top), left, top);
      emu.syncDCToCanvas(hdc);
    }

    if (lpUpdate) {
      // Bounding box of the area the moved bits no longer cover
      const u = { ...scroll };
      if (dy === 0 && dx > 0) u.right = Math.min(u.right, u.left + dx);
      else if (dy === 0 && dx < 0) u.left = Math.max(u.left, u.right + dx);
      else if (dx === 0 && dy > 0) u.bottom = Math.min(u.bottom, u.top + dy);
      else if (dx === 0 && dy < 0) u.top = Math.max(u.top, u.bottom + dy);
      else if (dx === 0 && dy === 0) u.right = u.left;
      h.writeRect(emu.resolveFarPtr(lpUpdate), u.left, u.top, u.right, u.bottom);
    }
    return 1;
  }, 221);

  // Ordinal 62: SetScrollPos(hWnd, nBar, nPos, bRedraw) — 8 bytes; returns the previous position
  user.register('SetScrollPos', 8, () => {
    const [hWnd, nBar, nPos] = emu.readPascalArgs16([2, 2, 2, 2]);
    const bar = getBar(hWnd, nBar, true);
    if (!bar) return 0;
    const old = bar.pos;
    bar.pos = Math.max(bar.min, Math.min(bar.max, s16(nPos)));
    return old;
  }, 62);

  // Ordinal 63: GetScrollPos(hWnd, nBar) — 4 bytes
  user.register('GetScrollPos', 4, () => {
    const [hWnd, nBar] = emu.readPascalArgs16([2, 2]);
    return getBar(hWnd, nBar, false)?.pos ?? 0;
  }, 63);

  // Ordinal 64: SetScrollRange(hWnd, nBar, nMinPos, nMaxPos, bRedraw) — 10 bytes
  user.register('SetScrollRange', 10, () => {
    const [hWnd, nBar, nMinPos, nMaxPos] = emu.readPascalArgs16([2, 2, 2, 2, 2]);
    const bar = getBar(hWnd, nBar, true);
    if (!bar) return 0;
    bar.min = s16(nMinPos);
    bar.max = Math.max(bar.min, s16(nMaxPos));
    bar.pos = Math.max(bar.min, Math.min(bar.max, bar.pos));
    return 1;
  }, 64);

  // Ordinal 65: GetScrollRange(hWnd, nBar, lpMinPos, lpMaxPos) — 12 bytes
  user.register('GetScrollRange', 12, () => {
    const [hWnd, nBar, lpMinPos, lpMaxPos] = emu.readPascalArgs16([2, 2, 4, 4]);
    const bar = getBar(hWnd, nBar, false);
    if (lpMinPos) emu.memory.writeU16(emu.resolveFarPtr(lpMinPos), (bar?.min ?? 0) & 0xFFFF);
    if (lpMaxPos) emu.memory.writeU16(emu.resolveFarPtr(lpMaxPos), (bar?.max ?? 0) & 0xFFFF);
    return 1;
  }, 65);

  // Ordinal 267: ShowScrollBar(hWnd, nBar, bShow) — 6 bytes
  user.register('ShowScrollBar', 6, () => 0, 267);

  // Ordinal 237: GetUpdateRgn(hWnd, hRgn, bErase) — 6 bytes
  user.register('GetUpdateRgn', 6, () => {
    const [hWnd] = emu.readPascalArgs16([2, 2, 2]);
    return emu.handles.get<WindowInfo>(hWnd)?.needsPaint ? SIMPLEREGION : NULLREGION;
  }, 237);

  // Ordinal 238: ExcludeUpdateRgn(hDC, hWnd) — 4 bytes
  user.register('ExcludeUpdateRgn', 4, () => SIMPLEREGION, 238);
}
