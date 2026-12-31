import type { Emulator } from '../../emulator';
import { leadByteRanges } from '../../memory';
import * as T from '../types';

const FRAME = 4, CAPTION = 18, MENU = 19;

/** Sizes of the parts of windows, in the look that the desktop has */
const METRICS: Record<number, number> = {
  [T.SM_CXVSCROLL]: 16, [T.SM_CYHSCROLL]: 16, [T.SM_CYVSCROLL]: 16, [T.SM_CXHSCROLL]: 16, [T.SM_CYVTHUMB]: 16, [T.SM_CXHTHUMB]: 16,
  [T.SM_CYCAPTION]: CAPTION, [T.SM_CXSIZE]: 18, [T.SM_CYSIZE]: 18, [T.SM_CYSMCAPTION]: 16, [T.SM_CXSMSIZE]: 15, [T.SM_CYSMSIZE]: 15,
  [T.SM_CXBORDER]: 1, [T.SM_CYBORDER]: 1, [T.SM_CXEDGE]: 2, [T.SM_CYEDGE]: 2,
  [T.SM_CXFIXEDFRAME]: 3, [T.SM_CYFIXEDFRAME]: 3, [T.SM_CXFRAME]: FRAME, [T.SM_CYFRAME]: FRAME,
  [T.SM_CYMENU]: MENU, [T.SM_CXMENUSIZE]: 18, [T.SM_CYMENUSIZE]: 18, [T.SM_CXMENUCHECK]: 13, [T.SM_CYMENUCHECK]: 13,
  [T.SM_CXICON]: 32, [T.SM_CYICON]: 32, [T.SM_CXSMICON]: 16, [T.SM_CYSMICON]: 16, [T.SM_CXCURSOR]: 32, [T.SM_CYCURSOR]: 32,
  [T.SM_CXICONSPACING]: 75, [T.SM_CYICONSPACING]: 75,
  [T.SM_CXMIN]: 112, [T.SM_CYMIN]: 27, [T.SM_CXMINTRACK]: 112, [T.SM_CYMINTRACK]: 27,
  [T.SM_CXMINIMIZED]: 160, [T.SM_CYMINIMIZED]: 24, [T.SM_CXMINSPACING]: 160, [T.SM_CYMINSPACING]: 24,
  [T.SM_CXDOUBLECLK]: 4, [T.SM_CYDOUBLECLK]: 4, [T.SM_CXDRAG]: 4, [T.SM_CYDRAG]: 4,
  [T.SM_MOUSEPRESENT]: 1, [T.SM_CMOUSEBUTTONS]: 3, [T.SM_MOUSEWHEELPRESENT]: 1, [T.SM_CMONITORS]: 1,
};

/** Windows of 16-bit programs have thinner frames */
const METRICS_16: Record<number, number> = {
  [T.SM_CXFIXEDFRAME]: 1, [T.SM_CYFIXEDFRAME]: 1, [T.SM_CXFRAME]: 1, [T.SM_CYFRAME]: 1, [T.SM_CYCAPTION]: 20, [T.SM_CYMENU]: 20,
};

export function systemMetric(emu: Emulator, index: number, win16 = false): number {
  const metrics = win16 ? { ...METRICS, ...METRICS_16 } : METRICS, frame = metrics[T.SM_CXFRAME];
  switch (index) {
    case T.SM_CXSCREEN: case T.SM_CXVIRTUALSCREEN: case T.SM_CXFULLSCREEN: return emu.screenWidth;
    case T.SM_CYSCREEN: case T.SM_CYVIRTUALSCREEN: return emu.screenHeight;
    case T.SM_CYFULLSCREEN: return emu.screenHeight - metrics[T.SM_CYCAPTION];
    case T.SM_CXMAXIMIZED: case T.SM_CXMAXTRACK: return emu.screenWidth + 2 * frame;
    case T.SM_CYMAXIMIZED: case T.SM_CYMAXTRACK: return emu.screenHeight + 2 * frame;
    case T.SM_DBCSENABLED: return leadByteRanges().length ? 1 : 0;
    default: return metrics[index] ?? 0;
  }
}

export function registerSystemMetrics(emu: Emulator): void {
  emu.registerDll('USER32.DLL').register('GetSystemMetrics', 1, () => systemMetric(emu, emu.readArg(0)));
}
