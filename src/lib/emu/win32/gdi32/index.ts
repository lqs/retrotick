import type { Emulator } from '../../emulator';
import { registerDC } from './dc';
import { registerDCState } from './dc-state';
import { registerMapMode } from './map-mode';
import { registerGetDIBits } from './get-dibits';
import { registerSelect } from './select';
import { registerGetObject } from './get-object';
import { registerTextMetrics } from './text-metrics';
import { registerBitmapBits } from './bitmap-bits';
import { registerBitmap } from './bitmap';
import { registerDraw } from './draw';
import { registerText } from './text';
import { registerTextOut } from './text-out';
import { registerGlyphs } from './glyphs';
import { registerFontEnum } from './font-enum';
import { registerFontResource } from './font-resource';
import { registerBrush } from './brush';
import { registerClip } from './clip';
import { registerRegion } from './region';
import { registerPixelFormat } from './pixel-format';
import { registerPalette } from './palette';
import { registerMetafile } from './metafile/index';

export type { DCInfo, BitmapInfo, PenInfo, BrushInfo } from './types';

export function registerGdi32(emu: Emulator): void {
  registerDC(emu);
  registerDCState(emu);
  registerMapMode(emu);
  registerGetDIBits(emu);
  registerSelect(emu);
  registerBitmap(emu);
  registerBitmapBits(emu);
  registerGetObject(emu);
  registerTextMetrics(emu);
  registerDraw(emu);
  registerText(emu);
  registerTextOut(emu);
  registerGlyphs(emu);
  registerFontEnum(emu);
  registerFontResource(emu);
  registerBrush(emu);
  registerClip(emu);
  registerRegion(emu);
  registerPixelFormat(emu);
  registerPalette(emu);
  registerMetafile(emu);
}
