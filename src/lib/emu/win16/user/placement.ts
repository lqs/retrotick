import type { Emulator, Win16Module } from '../../emulator';
import { ontoScreen, windowPlacement, type Placement } from '../../win32/user32/show-window';
import type { WindowInfo } from '../../win32/user32/types';
import { WS_CHILD } from '../../win32/types';

/** WINDOWPLACEMENT: length, flags, show command, two points and a rectangle, all of 16 bits */
const SIZEOF_WINDOWPLACEMENT16 = 22;

interface Actions { move: (hwnd: number, x: number, y: number, width: number, height: number, repaint: number) => void; show: (hwnd: number, command: number) => void }

export function registerPlacement(emu: Emulator, user: Win16Module, { move, show }: Actions): void {
  const { memory } = emu;
  const target = () => {
    const [hwnd, at] = emu.readPascalArgs16([2, 4]);
    return { hwnd, at, wnd: at ? emu.handles.get<WindowInfo>(hwnd) : null };
  };

  user.register('GetWindowPlacement', 6, () => {
    const { wnd, at } = target();
    if (!wnd) return 0;
    const { flags, show: command, minimized, maximized, normal } = windowPlacement(wnd);
    [SIZEOF_WINDOWPLACEMENT16, flags, command, ...minimized, ...maximized, ...normal].forEach((value, i) => memory.writeU16(at + i * 2, value & 0xFFFF));
    return 1;
  }, 370);

  user.register('SetWindowPlacement', 6, () => {
    const { hwnd, wnd, at } = target();
    if (!wnd) return 0;
    const given = [0, 1, 2, 3].map(i => memory.readI16(at + 14 + i * 2)) as Placement['normal'];
    const [x, y, right, bottom] = wnd.style & WS_CHILD ? given : ontoScreen(emu, given);
    if (right > x && bottom > y) move(hwnd, x, y, right - x, bottom - y, 1);
    show(hwnd, memory.readU16(at + 4));
    return 1;
  }, 371);
}
