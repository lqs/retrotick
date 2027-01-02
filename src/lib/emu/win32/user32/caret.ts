import type { ControlOverlay, Emulator } from '../../emulator';
import type { BitmapInfo } from '../gdi32/types';
import { clientSize } from './_helpers';
import { placeOfCharacter } from './edit-positions';
import type { WindowInfo } from './types';

/** The blinking mark at the place where text is entered, of windows that draw their text themselves */
export interface Caret {
  hwnd: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Times that HideCaret has to be taken back */
  hidden: number;
  color: string;
  image?: string;
}

const GRAY_CARET = 1, DEFAULT_BLINK_TIME = 530;
const ERROR_ACCESS_DENIED = 5;
export const CARET_CLASS = 'CARET';

/** What the page shows for the caret when its window is this one, whose client area starts at (x, y) */
export function caretOverlay(emu: Emulator, wnd: WindowInfo, x: number, y: number): ControlOverlay | null {
  const { caret } = emu, { cw, ch } = clientSize(wnd);
  if (!caret || caret.hwnd !== wnd.hwnd || caret.hidden || !wnd.visible) return null;
  const [left, top] = [Math.max(0, caret.x), Math.max(0, caret.y)], [right, bottom] = [Math.min(cw, caret.x + caret.width), Math.min(ch, caret.y + caret.height)];
  if (right <= left || bottom <= top) return null;
  return {
    controlId: 0, childHwnd: wnd.hwnd, className: CARET_CLASS, x: x + left, y: y + top, width: right - left, height: bottom - top, style: 0, exStyle: 0,
    title: '', checked: 0, fontHeight: 0, trackPos: emu.caretBlinkTime, trackMin: 0, trackMax: 0, bgColor: caret.color, image: caret.image,
  };
}

export function registerCaret(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');
  const arg = (index: number): number => emu.readArg(index);
  const changed = (): number => { emu.notifyControlOverlays(); return 1; };
  const denied = (): number => { emu.lastError = ERROR_ACCESS_DENIED; return 0; };

  user32.register('CreateCaret', 4, () => { // (window, bitmap, width, height)
    const hwnd = arg(0), handle = arg(1);
    if (!emu.handles.get<WindowInfo>(hwnd)) return 0;
    const bitmap = handle > GRAY_CARET && emu.handles.getType(handle) === 'bitmap' ? emu.handles.get<BitmapInfo>(handle) : null;
    let image: string | undefined;
    if (bitmap && typeof document !== 'undefined') {
      const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
      canvas.getContext('2d')!.drawImage(bitmap.canvas, 0, 0);
      image = canvas.toDataURL();
    }
    emu.caret = {
      hwnd, x: 0, y: 0, width: bitmap?.width ?? (arg(2) | 0 || 1), height: bitmap?.height ?? (arg(3) | 0 || 1), hidden: 1,
      color: handle === GRAY_CARET ? '#808080' : '#FFFFFF', image,
    };
    return changed();
  });
  user32.register('DestroyCaret', 0, () => {
    if (!emu.caret) return denied();
    emu.caret = null;
    return changed();
  });
  for (const [name, step] of [['ShowCaret', -1], ['HideCaret', 1]] as const) {
    user32.register(name, 1, () => { // (window, or 0 for the one that has it)
      const { caret } = emu;
      if (!caret || (arg(0) && arg(0) !== caret.hwnd)) return denied();
      if (!caret.hidden && step < 0) return 1;
      const before = caret.hidden;
      caret.hidden += step;
      return !before === !caret.hidden ? 1 : changed();
    });
  }
  user32.register('SetCaretPos', 2, () => {
    const { caret } = emu, [x, y] = [arg(0) | 0, arg(1) | 0];
    if (!caret) return denied();
    if (caret.x === x && caret.y === y) return 1;
    Object.assign(caret, { x, y });
    return caret.hidden ? 1 : changed();
  });
  user32.register('GetCaretPos', 1, () => {
    const field = emu.caret ? undefined : emu.handles.get<WindowInfo>(emu.focusedWindow)?.domInput;
    const { x, y } = emu.caret ?? (field && placeOfCharacter(field, field.selectionEnd ?? 0)) ?? { x: 0, y: 0 };
    emu.memory.writeU32(arg(0), x >>> 0);
    emu.memory.writeU32(arg(0) + 4, y >>> 0);
    return 1;
  });
  user32.register('GetCaretBlinkTime', 0, () => emu.caretBlinkTime);
  user32.register('SetCaretBlinkTime', 1, () => { emu.caretBlinkTime = arg(0) || DEFAULT_BLINK_TIME; return changed(); });
}
