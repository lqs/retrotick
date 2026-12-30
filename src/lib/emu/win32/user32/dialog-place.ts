import { type Emulator, getNextCascadePos } from '../../emulator';
import { WS_CHILD } from '../types';
import { clientOrigin } from './_helpers';
import type { WindowInfo } from './types';

const DS_ABSALIGN = 0x01, DS_CENTER = 0x0800;
/** CW_USEDEFAULT as dialog templates have it */
const USE_DEFAULT = -0x8000;

/** A position of a dialog template in pixels */
export const templatePos = (value: number, toPixels: (units: number) => number): number => (value === USE_DEFAULT ? value : toPixels(value));

/** Position of a new dialog; `x` and `y` are those of its template, in pixels unless they ask for the default */
export function dialogPlace(
  emu: Emulator, owner: number, style: number, x: number, y: number, width: number, height: number,
): { x: number; y: number } {
  if (style & WS_CHILD) return { x, y };
  const over = emu.handles.get<WindowInfo>(owner);
  if (!over) return getNextCascadePos(emu.screenWidth, emu.screenHeight);
  if (style & DS_CENTER) {
    x = over.x + ((over.width - width) >> 1);
    y = over.y + ((over.height - height) >> 1);
  } else if (!(style & DS_ABSALIGN)) {
    const origin = clientOrigin(emu, over);
    x = x === USE_DEFAULT ? origin.x : origin.x + x;
    y = y === USE_DEFAULT ? origin.y : origin.y + y;
  }
  return {
    x: Math.max(0, Math.min(x, emu.screenWidth - width)),
    y: Math.max(0, Math.min(y, emu.screenHeight - height)),
  };
}
