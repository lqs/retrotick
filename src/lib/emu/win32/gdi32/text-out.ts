import { isComboBox } from '../user32/combo-parts';
import type { WindowInfo } from '../user32/types';
import type { Emulator } from '../../emulator';
import { fillTextBitmap } from '../../emu-render';
import { applyFont, fontPixelSize, knownCell, lineAscent } from '../../../gdi';
import { OPAQUE } from '../types';
import { getDCFont, readTextA } from './_helpers';
import { drawingColor } from './monochrome';

const TA_UPDATECP = 1, TA_RIGHT = 2, TA_CENTER = 6, TA_BOTTOM = 8, TA_BASELINE = 24;
const HORIZONTAL = TA_CENTER, VERTICAL = TA_BASELINE;
const ETO_OPAQUE = 2, ETO_CLIPPED = 4;
const GDI_ERROR = 0xFFFFFFFF;
/** Height of a line compared with that of its characters */
const CELL_TO_CHARACTER = 1.2;

/** tmHeight of the font of a DC: LOGFONT gives it directly, or as a negative character height */
export function cellHeight(emu: Emulator, hdc: number): number {
  const font = getDCFont(emu, hdc), size = fontPixelSize(font);
  return knownCell(font)?.height ?? (font.height < 0 ? Math.round(size * CELL_TO_CHARACTER) : size);
}

export function registerTextOut(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { memory } = emu;
  const read = (hdc: number, address: number, count: number, wide: boolean): string =>
    (!address || count <= 0 ? '' : wide ? Array.from({ length: count }, (_, i) => String.fromCharCode(memory.readU16(address + i * 2))).join('') : readTextA(emu, hdc, address, count));

  const draw = (hdc: number, x: number, y: number, options: number, rect: number, text: string): number => {
    const dc = emu.getDC(hdc);
    if (!dc) return 0;
    const { ctx } = dc, font = getDCFont(emu, hdc), align = dc.textAlign ?? 0;
    const [left, top, right, bottom] = rect ? [0, 4, 8, 12].map(offset => memory.readI32(rect + offset)) : [0, 0, 0, 0];
    if (rect && options & ETO_OPAQUE) {
      ctx.fillStyle = drawingColor(dc, dc.bkColor);
      ctx.fillRect(left, top, right - left, bottom - top);
    }
    // A program that subclasses a combo box may write the text of it by itself
    const wnd = text && dc.hwnd ? emu.handles.get<WindowInfo>(dc.hwnd) : null;
    if (wnd?.wndProc && !wnd.selfPainted && isComboBox(wnd)) {
      wnd.selfPainted = true;
      emu.notifyControlOverlays();
    }
    if (text) {
      applyFont(ctx, font);
      const { width } = ctx.measureText(text), height = cellHeight(emu, hdc);
      if (align & TA_UPDATECP) [x, y] = [dc.penPosX, dc.penPosY];
      const horizontal = align & HORIZONTAL, vertical = align & VERTICAL;
      const startX = horizontal === TA_CENTER ? x - Math.round(width / 2) : horizontal === TA_RIGHT ? x - Math.round(width) : x;
      const startY = vertical === TA_BASELINE ? y - lineAscent(font, height) : vertical === TA_BOTTOM ? y - height : y;
      if (align & TA_UPDATECP && horizontal !== TA_CENTER) dc.penPosX += horizontal === TA_RIGHT ? -Math.round(width) : Math.round(width);

      const clipped = rect && options & ETO_CLIPPED;
      if (clipped) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, right - left, bottom - top);
        ctx.clip();
      }
      if (dc.bkMode === OPAQUE) {
        ctx.fillStyle = drawingColor(dc, dc.bkColor);
        ctx.fillRect(startX, startY, width, height);
      }
      ctx.fillStyle = drawingColor(dc, dc.textColor);
      ctx.textBaseline = 'top';
      fillTextBitmap(ctx, text, startX, startY, !dc.sharpText);
      if (clipped) ctx.restore();
    }
    emu.syncDCToCanvas(hdc);
    return 1;
  };

  for (const [suffix, wide] of [['A', false], ['W', true]] as const) {
    // TextOut(hdc, x, y, text, count)
    gdi32.register(`TextOut${suffix}`, 5, () => {
      const [hdc, x, y, address, count] = [0, 1, 2, 3, 4].map(i => emu.readArg(i));
      return draw(hdc, x | 0, y | 0, 0, 0, read(hdc, address, count, wide));
    });
    // ExtTextOut(hdc, x, y, options, rectangle, text, count, distances)
    gdi32.register(`ExtTextOut${suffix}`, 8, () => {
      const [hdc, x, y, options, rect, address, count] = [0, 1, 2, 3, 4, 5, 6].map(i => emu.readArg(i));
      return draw(hdc, x | 0, y | 0, options, rect, read(hdc, address, count, wide));
    });
  }

  gdi32.register('SetTextAlign', 2, () => {
    const dc = emu.getDC(emu.readArg(0));
    if (!dc) return GDI_ERROR;
    const before = dc.textAlign ?? 0;
    dc.textAlign = emu.readArg(1);
    return before;
  });
  gdi32.register('GetTextAlign', 1, () => {
    const dc = emu.getDC(emu.readArg(0));
    return dc ? dc.textAlign ?? 0 : GDI_ERROR;
  });
}
