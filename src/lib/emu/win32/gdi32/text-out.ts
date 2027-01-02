import { isComboBox } from '../user32/combo-parts';
import type { WindowInfo } from '../user32/types';
import type { Emulator } from '../../emulator';
import { fillTextBitmap } from '../../emu-render';
import { isSymbolFont } from './symbol-fonts';
import { applyFont, fontPixelSize, knownCell, lineAscent } from '../../../gdi';
import { OPAQUE } from '../types';
import { encodeMBCS } from '../../memory';
import { getDCFont, readTextA, readTextW } from './_helpers';
import { drawingColor } from './monochrome';

const TA_UPDATECP = 1, TA_RIGHT = 2, TA_CENTER = 6, TA_BOTTOM = 8, TA_BASELINE = 24;
const HORIZONTAL = TA_CENTER, VERTICAL = TA_BASELINE;
const ETO_OPAQUE = 2, ETO_CLIPPED = 4, ETO_PDY = 0x2000;
const GDI_ERROR = 0xFFFFFFFF;
/** Height of a line compared with that of its characters */
const CELL_TO_CHARACTER = 1.2;

/** tmHeight of the font of a DC: LOGFONT gives it directly, or as a negative character height */
export function cellHeight(emu: Emulator, hdc: number): number {
  const font = getDCFont(emu, hdc), size = fontPixelSize(font);
  return knownCell(font)?.height ?? (font.height < 0 ? Math.round(size * CELL_TO_CHARACTER) : size);
}

/** Distance from the place that a program wants for a character up to which it stays where the browser puts it */
const NEAR_ENOUGH = 0.75;

/** Parts of a text that can be drawn at once although the program says where every character goes */
function spaced(ctx: { measureText: (text: string) => { width: number } }, text: string, steps: number[]): { text: string; x: number }[] {
  const parts: { text: string; x: number }[] = [];
  let begin = 0, x = 0, wanted = 0;
  for (let i = 0; i < text.length; i++) {
    if (i > begin && Math.abs(x + ctx.measureText(text.slice(begin, i)).width - wanted) > NEAR_ENOUGH) {
      parts.push({ text: text.slice(begin, i), x });
      begin = i;
      x = wanted;
    }
    wanted += steps[i];
  }
  return [...parts, { text: text.slice(begin), x }];
}

export function registerTextOut(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL'), { memory } = emu;
  const read = (hdc: number, address: number, count: number, wide: boolean): string =>
    (!address || count <= 0 ? '' : wide ? readTextW(emu, hdc, address, count) : readTextA(emu, hdc, address, count));

  const draw = (hdc: number, x: number, y: number, options: number, rect: number, text: string, steps?: number[]): number => {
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
      const width = steps ? steps.reduce((sum, step) => sum + step, 0) : ctx.measureText(text).width, height = cellHeight(emu, hdc);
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
      // The browser may take symbols from a font of other proportions: only the base line is the same there
      const fromBase = isSymbolFont(font.faceName), textY = fromBase ? startY + lineAscent(font, height) : startY;
      ctx.textBaseline = fromBase ? 'alphabetic' : 'top';
      for (const part of steps ? spaced(ctx, text, steps) : [{ text, x: 0 }]) fillTextBitmap(ctx, part.text, startX + part.x, textY, !dc.sharpText);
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
      const [hdc, x, y, options, rect, address, count, distances] = [0, 1, 2, 3, 4, 5, 6, 7].map(i => emu.readArg(i));
      const text = read(hdc, address, count, wide);
      if (!distances || !text) return draw(hdc, x | 0, y | 0, options, rect, text);
      const size = options & ETO_PDY ? 8 : 4, given = Array.from({ length: count }, (_, i) => memory.readU32(distances + i * size) | 0);
      // In ANSI text the distances belong to bytes, of which a character may have two
      let at = 0;
      const steps = given.length === text.length ? given : Array.from(text, character => {
        const bytes = encodeMBCS(character).length;
        return given.slice(at, at += bytes).reduce((sum, step) => sum + step, 0);
      });
      return draw(hdc, x | 0, y | 0, options, rect, text, steps);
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
