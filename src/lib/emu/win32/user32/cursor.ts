import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import { clientOrigin } from './_helpers';

/** Show the current cursor, or none, over the window */
function updateCursorShape(emu: Emulator): void {
  if (!emu.canvas) return;
  const css = emu.cursorDisplayCount < 0 ? 'none' : emu.handles.get<{ css?: string }>(emu.currentCursor)?.css || 'default';
  emu.canvas.style.cursor = css;
  if (emu.canvas.parentElement) emu.canvas.parentElement.style.cursor = css;
}

/** Returns the cursor there was before */
export function setCursor(emu: Emulator, hCursor: number): number {
  const previous = emu.currentCursor;
  emu.currentCursor = hCursor;
  updateCursorShape(emu);
  return previous;
}

/** Returns the new display count */
export function showCursor(emu: Emulator, show: boolean): number {
  emu.cursorDisplayCount += show ? 1 : -1;
  updateCursorShape(emu);
  return emu.cursorDisplayCount;
}

/** Mouse position on the screen, given where the client area of a window begins */
export function cursorPosition(emu: Emulator, originOf: (hwnd: number) => { x: number; y: number }): { x: number; y: number } {
  const origin = originOf(emu.pointer.hwnd);
  const position = { x: origin.x + emu.pointer.x, y: origin.y + emu.pointer.y };
  const clip = emu.cursorClip;
  if (!clip) return position;
  return {
    x: Math.max(clip.left, Math.min(clip.right - 1, position.x)),
    y: Math.max(clip.top, Math.min(clip.bottom - 1, position.y)),
  };
}

export function registerCursor(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');
  const position = () => cursorPosition(emu, hwnd => clientOrigin(emu, hwnd ? emu.handles.get<WindowInfo>(hwnd) : null));

  user32.register('SetCursor', 1, () => setCursor(emu, emu.readArg(0)));
  user32.register('GetCursor', 0, () => emu.currentCursor);
  user32.register('ShowCursor', 1, () => showCursor(emu, emu.readArg(0) !== 0));

  user32.register('GetCursorPos', 1, () => {
    const address = emu.readArg(0);
    const { x, y } = position();
    emu.memory.writeU32(address, x >>> 0);
    emu.memory.writeU32(address + 4, y >>> 0);
    return 1;
  });
  user32.register('SetCursorPos', 2, () => {
    emu.pointer = { hwnd: 0, x: emu.readArg(0) | 0, y: emu.readArg(1) | 0 };
    return 1;
  });
  // Windows keeps the position with each message; this is the current one
  user32.register('GetMessagePos', 0, () => {
    const { x, y } = position();
    return (((y & 0xFFFF) << 16) | (x & 0xFFFF)) >>> 0;
  });

  user32.register('ClipCursor', 1, () => {
    const address = emu.readArg(0);
    const read = (index: number) => emu.memory.readU32(address + index * 4) | 0;
    emu.cursorClip = address ? { left: read(0), top: read(1), right: read(2), bottom: read(3) } : null;
    return 1;
  });
  user32.register('GetClipCursor', 1, () => {
    const address = emu.readArg(0);
    const clip = emu.cursorClip ?? { left: 0, top: 0, right: emu.screenWidth, bottom: emu.screenHeight };
    [clip.left, clip.top, clip.right, clip.bottom].forEach((value, i) => emu.memory.writeU32(address + i * 4, value >>> 0));
    return 1;
  });
}
