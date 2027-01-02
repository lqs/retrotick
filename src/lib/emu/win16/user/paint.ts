import { releaseFrameDC } from '../../frame-dc';
import type { Emulator, Win16Module } from '../../emulator';
import type { WindowInfo } from '../../win32/user32/types';
import { getClientSize } from '../../win32/user32/_helpers';
import { WM_ERASEBKGND, WM_PAINT, WS_CHILD } from '../../win32/types';
import { RDW_UPDATENOW, startPaint } from '../../win32/user32/update-region';
import { continueWith16 } from '../../emu-exec16';
import { mustPaint, takePaint } from '../../update-area';
import { Scratch } from '../shared';
import { defaultDialogMessage } from './dialog-messages';
import { ansiLength } from '../../memory';
import type { Win16UserHelpers } from './index';

// Win16 USER module — Painting & DC

const SIZEOF_PAINTSTRUCT_16 = 32;
/** Arguments that the functions take off the stack */
const BEGIN_PAINT_BYTES = 6, REDRAW_WINDOW_BYTES = 10;

export function registerWin16UserPaint(emu: Emulator, user: Win16Module, h: Win16UserHelpers): void {
  const wideRect = new Scratch(emu);
  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 32: GetWindowRect(hWnd, lpRect_ptr) — 6 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('GetWindowRect', 6, () => {
    const [hWnd, lpRect] = emu.readPascalArgs16([2, 4]);
    if (lpRect && !hWnd) h.writeRect(lpRect, 0, 0, emu.screenWidth, emu.screenHeight);
    else if (lpRect) {
      const wnd = emu.handles.get<WindowInfo>(hWnd);
      if (wnd) {
        const parent = wnd.style & WS_CHILD ? h.clientOrigin(wnd.parent) : { x: 0, y: 0 }, sx = parent.x + wnd.x, sy = parent.y + wnd.y;
        h.writeRect(lpRect, sx, sy, sx + wnd.width, sy + wnd.height);
      } else {
        h.writeRect(lpRect, 0, 0, 640, 480);
      }
    }
    return 1;
  }, 32);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 33: GetClientRect(hWnd, lpRect_ptr) — 6 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('GetClientRect', 6, () => {
    const [hWnd, lpRect] = emu.readPascalArgs16([2, 4]);
    if (lpRect && !hWnd) h.writeRect(lpRect, 0, 0, emu.screenWidth, emu.screenHeight);
    else if (lpRect) {
      if (hWnd === emu.mainWindow && emu.canvas) {
        h.writeRect(lpRect, 0, 0, emu.canvas.width, emu.canvas.height);
      } else {
        const wnd = emu.handles.get<WindowInfo>(hWnd);
        if (wnd) {
          const { cw, ch } = getClientSize(wnd.style, !!wnd.hMenu, wnd.width, wnd.height, true);
          h.writeRect(lpRect, 0, 0, cw, ch);
        } else {
          h.writeRect(lpRect, 0, 0, 640, 480);
        }
      }
    }
    return 1;
  }, 33);


  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 38: GetWindowTextLength(hWnd) — 2 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('GetWindowTextLength', 2, () => {
    const hWnd = emu.readArg16(0);
    const wnd = emu.handles.get<WindowInfo>(hWnd);
    return ansiLength(wnd?.title ?? '');
  }, 38);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 39: BeginPaint(hWnd, lpPaint_ptr) — 6 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('BeginPaint', 6, () => {
    const [window, at] = emu.readPascalArgs16([2, 4]), hwnd = window || emu.mainWindow;
    return startPaint(emu, hwnd, (hdc, [left, top, right, bottom], stillToErase) => {
      if (!at) return hdc;
      emu.memory.fill(at, SIZEOF_PAINTSTRUCT_16, 0);
      emu.memory.writeU16(at, hdc);
      emu.memory.writeU16(at + 2, stillToErase ? 1 : 0);
      h.writeRect(at + 4, left, top, right, bottom);
      return hdc;
    }, (wnd, hdc, after) => continueWith16(emu, wnd.wndProc, [hwnd, WM_ERASEBKGND, hdc, 0], BEGIN_PAINT_BYTES,
      erased => after(erased & 0xFFFF || (wnd.dlgProc ? defaultDialogMessage(emu, hwnd, WM_ERASEBKGND, hdc) : 0))));
  }, 39);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 40: EndPaint(hWnd, lpPaint_ptr) — 6 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('EndPaint', 6, () => {
    const [hWnd] = emu.readPascalArgs16([2, 4]);
    emu.endPaint(hWnd || emu.mainWindow, 0);
    emu.notifyControlOverlays();
    return 0;
  }, 40);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 66: GetDC(hWnd) — 2 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('GetDC', 2, () => {
    const hWnd = emu.readArg16(0);
    return emu.getWindowDC(hWnd); // 0: the screen
  }, 66);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 68: ReleaseDC(hWnd, hDC) — 4 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('ReleaseDC', 4, () => {
    const [_hWnd, hDC] = emu.readPascalArgs16([2, 2]);
    if (!releaseFrameDC(emu, hDC)) emu.releaseChildDC(hDC);
    return 1;
  }, 68);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 124: UpdateWindow(hWnd) — 2 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('UpdateWindow', 2, () => {
    const hWnd = emu.readArg16(0);
    if (hWnd) {
      const wnd = emu.handles.get<WindowInfo>(hWnd);
      if (mustPaint(emu, wnd) && wnd.wndProc) {
        // UpdateWindow sends WM_PAINT synchronously (bypasses queue)
        takePaint(wnd);
        return emu.tailCallWndProc16(wnd.wndProc, hWnd, WM_PAINT, 0, 0);
      }
    }
    return 0;
  }, 124);

  // (window, rectangle, region, flags)
  user.register('RedrawWindow', REDRAW_WINDOW_BYTES, () => {
    const [hwnd, rect, region, flags] = emu.readPascalArgs16([2, 4, 2, 2]);
    const area = rect ? wideRect.get() : 0;
    for (let i = 0; area && i < 4; i++) emu.memory.writeU32(area + i * 4, emu.memory.readI16(rect + i * 2) >>> 0);
    const result = emu.callApi('USER32.DLL:RedrawWindow', hwnd, area, region, flags & ~RDW_UPDATENOW);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!(flags & RDW_UPDATENOW) || !mustPaint(emu, wnd) || !wnd.visible || !wnd.wndProc || wnd.painting) return result;
    takePaint(wnd);
    return continueWith16(emu, wnd.wndProc, [hwnd, WM_PAINT, 0, 0], REDRAW_WINDOW_BYTES, () => 1);
  }, 290);
}
