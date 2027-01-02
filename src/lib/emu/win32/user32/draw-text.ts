import type { Emulator } from '../../emulator';
import { applyFont, fontPixelSize, type GdiCtx } from '../../../gdi';
import { fillTextBitmap } from '../../emu-render';
import { getDCFont } from '../gdi32/_helpers';
import { withScratch } from '../gdi32/metafile/format';
import { inPixels, needsScaling, scaleOf, toDrawing } from '../gdi32/scaling';
import type { DCInfo } from '../gdi32/types';
import { drawingColor } from '../gdi32/monochrome';
import {
  SIZEOF_RECT, OPAQUE, DT_CENTER, DT_RIGHT, DT_VCENTER, DT_BOTTOM, DT_WORDBREAK, DT_SINGLELINE,
  DT_EXPANDTABS, DT_NOCLIP, DT_CALCRECT, DT_NOPREFIX, DT_END_ELLIPSIS, DT_WORD_ELLIPSIS,
} from '../types';

const TAB_SPACES = ' '.repeat(8);
// Whitespace runs, single CJK characters and everything else between them
const WRAP_TOKENS = /\s+|[\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]|[^\s\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]+/g;

interface Line { text: string; underline: number }

/** Strip '&' prefixes; underline is the index of the accelerator character or -1 */
function parseLine(raw: string, format: number): Line {
  if (format & DT_NOPREFIX) return { text: raw, underline: -1 };
  let text = '', underline = -1;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '&' && i + 1 < raw.length) {
      i++;
      if (raw[i] !== '&') underline = text.length;
    }
    text += raw[i];
  }
  return { text, underline };
}

function breakLines(ctx: GdiCtx, text: string, width: number, format: number): Line[] {
  if (format & DT_SINGLELINE) return [parseLine(text.replace(/\r\n|\r|\n/g, ' '), format)];
  const out: Line[] = [];
  for (const para of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!(format & DT_WORDBREAK) || width <= 0) { out.push(parseLine(para, format)); continue; }
    let cur = '';
    for (const token of para.match(WRAP_TOKENS) ?? ['']) {
      if (cur && token.trim() && ctx.measureText(parseLine(cur + token, format).text).width > width) {
        out.push(parseLine(cur.trimEnd(), format));
        cur = token;
      } else {
        cur += token;
      }
    }
    out.push(parseLine(cur, format));
  }
  return out;
}

function ellipsize(ctx: GdiCtx, line: Line, width: number): Line {
  if (ctx.measureText(line.text).width <= width) return line;
  let n = line.text.length;
  while (n > 0 && ctx.measureText(line.text.slice(0, n) + '...').width > width) n--;
  return { text: line.text.slice(0, n) + '...', underline: line.underline < n ? line.underline : -1 };
}

/** DrawText: returns the height of the text, measured from the top of the rectangle */
export function drawText(emu: Emulator, hdc: number, text: string, rectPtr: number, format: number): number {
  const dc = emu.getDC(hdc);
  if (!dc || !rectPtr) return 0;
  if (!needsScaling(dc)) return drawInPixels(emu, dc, hdc, text, rectPtr, format);
  const { memory } = emu, edge = (i: number) => memory.readI32(rectPtr + i * 4), scale = scaleOf(dc);
  const a = toDrawing(dc, edge(0), edge(1)), b = toDrawing(dc, edge(2), edge(3));
  const box = [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
  return withScratch(emu, SIZEOF_RECT, at => {
    box.forEach((value, i) => memory.writeU32(at + i * 4, value >>> 0));
    const height = inPixels(dc, () => drawInPixels(emu, dc, hdc, text, at, format));
    if (format & DT_CALCRECT) {
      memory.writeU32(rectPtr + 8, (edge(0) + Math.ceil((memory.readI32(at + 8) - box[0]) / scale.x)) >>> 0);
      memory.writeU32(rectPtr + 12, (edge(1) + Math.round((memory.readI32(at + 12) - box[1]) / scale.y)) >>> 0);
    }
    return Math.round(height / scale.y);
  });
}

function drawInPixels(emu: Emulator, dc: DCInfo, hdc: number, text: string, rectPtr: number, format: number): number {
  const left = emu.memory.readI32(rectPtr), top = emu.memory.readI32(rectPtr + 4);
  const right = emu.memory.readI32(rectPtr + 8), bottom = emu.memory.readI32(rectPtr + 12);
  const width = right - left;

  const { ctx } = dc;
  const font = getDCFont(emu, hdc);
  applyFont(ctx, font);
  const size = fontPixelSize(font);
  const lineH = font.height < 0 ? Math.round(size * 1.2) : size;
  if (format & DT_EXPANDTABS) text = text.replace(/\t/g, TAB_SPACES);
  let lines = breakLines(ctx, text, width, format);
  // The letters of the pixel font are a little wider than those that the text was laid out for
  if (font.onBitmap && !(format & (DT_CALCRECT | DT_NOCLIP)) && lines.some(line => ctx.measureText(line.text).width > width)) {
    applyFont(ctx, { ...font, onBitmap: false });
    lines = breakLines(ctx, text, width, format);
  }
  const height = lines.length * lineH;

  if (format & DT_CALCRECT) {
    const w = Math.max(0, ...lines.map(l => Math.ceil(ctx.measureText(l.text).width)));
    emu.memory.writeU32(rectPtr + 8, (left + w) >>> 0);
    emu.memory.writeU32(rectPtr + 12, (top + height) >>> 0);
    return height;
  }
  if (format & (DT_END_ELLIPSIS | DT_WORD_ELLIPSIS)) lines = lines.map(l => ellipsize(ctx, l, width));

  let y = top;
  if (format & DT_SINGLELINE) {
    if (format & DT_VCENTER) y = top + Math.trunc((bottom - top - lineH) / 2);
    else if (format & DT_BOTTOM) y = bottom - lineH;
  }
  const offset = y - top;

  ctx.save();
  if (!(format & DT_NOCLIP)) {
    ctx.beginPath();
    ctx.rect(left, top, width, bottom - top);
    ctx.clip();
  }
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  for (const { text: line, underline } of lines) {
    const w = Math.ceil(ctx.measureText(line).width);
    const x = format & DT_CENTER ? left + Math.trunc((width - w) / 2) : format & DT_RIGHT ? right - w : left;
    if (dc.bkMode === OPAQUE) {
      ctx.fillStyle = drawingColor(dc, dc.bkColor);
      ctx.fillRect(x, y, w, lineH);
    }
    ctx.fillStyle = drawingColor(dc, dc.textColor);
    fillTextBitmap(ctx, line, x, y + lineH / 2, !dc.sharpText);
    if (underline >= 0) {
      const ux = Math.round(x + ctx.measureText(line.slice(0, underline)).width);
      ctx.fillRect(ux, y + Math.round((lineH + size) / 2) - 1, Math.round(ctx.measureText(line[underline]).width), 1);
    }
    y += lineH;
  }
  ctx.restore();
  emu.syncDCToCanvas(hdc);
  return offset + height;
}
