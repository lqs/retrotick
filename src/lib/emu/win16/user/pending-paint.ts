import type { Emulator, WinMsg } from '../../emulator';
import { cursorPosition } from '../../win32/user32/cursor';
import type { WindowInfo } from '../../win32/user32/types';
import { WM_ERASEBKGND, WM_PAINT } from '../../win32/types';
import { mustPaint, takePaint, updateArea, validate } from '../../update-area';
import { isWindowVisible } from '../../win32/user32/find-window';

/** The window that was sent the last WM_ERASEBKGND, and the DC handed out with it, per emulator */
const eraseDCs = new WeakMap<Emulator, { wnd: WindowInfo; hdc: number }>();

/** Fill in a MSG: window, message, wParam, lParam, time, position of the mouse on the screen */
export function writeMessage(emu: Emulator, at: number, { hwnd, message, wParam, lParam }: WinMsg): void {
  const { memory } = emu;
  [hwnd, message, wParam].forEach((value, i) => memory.writeU16(at + i * 2, value & 0xFFFF));
  memory.writeU32(at + 6, lParam >>> 0);
  memory.writeU32(at + 10, Date.now() & 0xFFFFFFFF);
  const { x, y } = cursorPosition(emu, window => emu.originOnScreen(window));
  memory.writeU16(at + 14, x & 0xFFFF);
  memory.writeU16(at + 16, y & 0xFFFF);
}

/** The windows waiting to be painted; a hidden one waits until it is shown */
export function* windowsToPaint(emu: Emulator): Generator<[number, WindowInfo]> {
  for (const [hwnd, wnd] of emu.handles.findByType('window') as [number, WindowInfo][]) {
    if (mustPaint(emu, wnd) && isWindowVisible(emu, hwnd)) yield [hwnd, wnd];
  }
}

/** A DC to erase the background with, only where the window has to be painted */
export function startErase(emu: Emulator, hwnd: number, wnd: WindowInfo): number {
  releaseEraseDC(emu);
  wnd.needsErase = false;
  wnd.paintArea = updateArea(wnd);
  const hdc = emu.getWindowDC(hwnd);
  eraseDCs.set(emu, { wnd, hdc });
  return hdc;
}

/** The DC is valid until the program asks for the next message */
export function releaseEraseDC(emu: Emulator): void {
  const last = eraseDCs.get(emu);
  if (!last) return;
  eraseDCs.delete(emu);
  last.wnd.paintArea = undefined;
  emu.releaseChildDC(last.hdc);
}

/** Paint a window that has no procedure of its own with the brush of its class */
export function eraseWithClassBrush(emu: Emulator, hwnd: number, wnd: WindowInfo): void {
  const erase = wnd.needsErase;
  validate(wnd);
  const brush = erase && wnd.classInfo.hbrBackground ? emu.getBrush(wnd.classInfo.hbrBackground) : null;
  if (!brush || brush.isNull) return;
  const hdc = emu.getWindowDC(hwnd);
  const dc = emu.getDC(hdc);
  if (dc) {
    const { color } = brush;
    dc.ctx.fillStyle = `rgb(${color & 0xFF},${(color >> 8) & 0xFF},${(color >> 16) & 0xFF})`;
    dc.ctx.fillRect(0, 0, wnd.width, wnd.height);
    emu.syncDCToCanvas(hdc);
  }
  emu.releaseChildDC(hdc);
}

/** Write the WM_PAINT of the first window that has to be painted, or the WM_ERASEBKGND before it; false when there is none */
export function takePaintMessage(emu: Emulator, lpMsg: number, remove: boolean): boolean {
  for (const [hwnd, wnd] of windowsToPaint(emu)) {
    if (!wnd.wndProc) { eraseWithClassBrush(emu, hwnd, wnd); continue; }
    if (remove && wnd.needsErase) {
      writeMessage(emu, lpMsg, { hwnd, message: WM_ERASEBKGND, wParam: startErase(emu, hwnd, wnd), lParam: 0 });
      return true;
    }
    // Cleared now, not by BeginPaint: a program may paint with GetDC, and would get WM_PAINT for ever
    if (remove) takePaint(wnd);
    writeMessage(emu, lpMsg, { hwnd, message: WM_PAINT, wParam: 0, lParam: 0 });
    return true;
  }
  return false;
}
