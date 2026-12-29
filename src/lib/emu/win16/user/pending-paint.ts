import type { Emulator } from '../../emulator';
import type { WindowInfo } from '../../win32/user32/types';
import { WM_ERASEBKGND } from '../../win32/types';
import { isWindowVisible } from '../../win32/user32/find-window';

/** The DC handed out with the last WM_ERASEBKGND, per emulator */
const eraseDCs = new WeakMap<Emulator, number>();

/** The windows waiting to be painted; a hidden one waits until it is shown */
export function* windowsToPaint(emu: Emulator): Generator<[number, WindowInfo]> {
  for (const [hwnd, wnd] of emu.handles.findByType('window') as [number, WindowInfo][]) {
    if (wnd?.needsPaint && isWindowVisible(emu, hwnd)) yield [hwnd, wnd];
  }
}

/** Fill in a WM_ERASEBKGND message, whose DC is valid until the program asks for the next message */
export function writeEraseMessage(emu: Emulator, lpMsg: number, hwnd: number): void {
  const hdc = emu.getWindowDC(hwnd);
  eraseDCs.set(emu, hdc);
  emu.memory.writeU16(lpMsg, hwnd);
  emu.memory.writeU16(lpMsg + 2, WM_ERASEBKGND);
  emu.memory.writeU16(lpMsg + 4, hdc);
  emu.memory.writeU32(lpMsg + 6, 0);
  emu.memory.writeU32(lpMsg + 10, Date.now() & 0xFFFFFFFF);
}

export function releaseEraseDC(emu: Emulator): void {
  const hdc = eraseDCs.get(emu);
  if (!hdc) return;
  eraseDCs.delete(emu);
  emu.releaseChildDC(hdc);
}

/** Paint a window that has no procedure of its own with the brush of its class */
export function eraseWithClassBrush(emu: Emulator, hwnd: number, wnd: WindowInfo): void {
  const erase = wnd.needsErase;
  wnd.needsErase = false;
  wnd.needsPaint = false;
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
