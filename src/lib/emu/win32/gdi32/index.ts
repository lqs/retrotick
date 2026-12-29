import type { Emulator } from '../../emulator';
import { registerDC } from './dc';
import { registerDCState } from './dc-state';
import { registerMapMode } from './map-mode';
import { registerGetDIBits } from './get-dibits';
import { registerSelect } from './select';
import { registerBitmap } from './bitmap';
import { registerDraw } from './draw';
import { registerText } from './text';
import { registerFontEnum } from './font-enum';
import { registerBrush } from './brush';
import { registerRegion } from './region';
import { registerPalette } from './palette';
import { registerMetafile } from './metafile';

export type { DCInfo, BitmapInfo, PenInfo, BrushInfo } from './types';

export function registerGdi32(emu: Emulator): void {
  registerDC(emu);
  registerDCState(emu);
  registerMapMode(emu);
  registerGetDIBits(emu);
  registerSelect(emu);
  registerBitmap(emu);
  registerDraw(emu);
  registerText(emu);
  registerFontEnum(emu);
  registerBrush(emu);
  registerRegion(emu);
  registerPalette(emu);
  registerMetafile(emu);
}
