import type { Emulator } from '../../emulator';
import { WM_MOUSEMOVE, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_LBUTTONDBLCLK } from '../types';

const VK_LBUTTON = 1, VK_ESCAPE = 0x1B, DRAG_DISTANCE = 4, POLL_MS = 10;
const MOUSE_MESSAGES = [WM_MOUSEMOVE, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_LBUTTONDBLCLK];

/** DragDetect(window, point): waits until the mouse has moved far enough to drag, or the button is up */
export function registerDragDetect(emu: Emulator): void {
  emu.registerDll('USER32.DLL').register('DragDetect', 3, () => {
    const start = emu.pointer;
    if (!emu.keyStates.has(VK_LBUTTON)) return 0;
    const complete = emu.suspendCall(), queue = emu.messageQueue;
    const look = (): void => {
      const { pointer } = emu;
      const dragged = Math.abs(pointer.x - start.x) >= DRAG_DISTANCE || Math.abs(pointer.y - start.y) >= DRAG_DISTANCE;
      if (!dragged && emu.keyStates.has(VK_LBUTTON) && !emu.keyStates.has(VK_ESCAPE)) { setTimeout(look, POLL_MS); return; }
      // The messages of this movement have been dealt with
      for (let i = queue.length - 1; i >= 0; i--) if (MOUSE_MESSAGES.includes(queue[i].message)) queue.splice(i, 1);
      complete(() => (dragged ? 1 : 0));
    };
    setTimeout(look, POLL_MS);
    return undefined;
  });
}
