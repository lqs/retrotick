import { encodeMBCS } from '../../memory';
import type { Emulator } from '../../emulator';
import { fillTextBitmap } from '../../emu-render';
import { drawingColor } from './monochrome';
import { codePageOfCharset, getDCFont, readTextA } from './_helpers';
import { cellHeight } from './text-out';
import { applyFont, loadPixelFonts, measureTextWidth, type GdiFont } from '../../../gdi';

export function registerText(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  const getFontSize = (hdc: number): number => cellHeight(emu, hdc);

  // DrawTextA is a USER32 function — the full implementation with word-wrap
  // is in user32/text.ts. Only register under GDI32 as a simple fallback.
  gdi32.register('DrawTextA', 5, () => {
    const hdc = emu.readArg(0);
    const strPtr = emu.readArg(1);
    let count = emu.readArg(2) | 0;
    const rectPtr = emu.readArg(3);

    const dc = emu.getDC(hdc);
    if (!dc) return 0;

    const text = count === -1
      ? emu.memory.readCString(strPtr)
      : readTextA(emu, hdc, strPtr, count);

    const left = emu.memory.readI32(rectPtr);
    const top = emu.memory.readI32(rectPtr + 4);

    applyFont(dc.ctx, getDCFont(emu, hdc));
    dc.ctx.fillStyle = drawingColor(dc, dc.textColor);
    dc.ctx.textBaseline = 'top';
    fillTextBitmap(dc.ctx, text, left, top, !dc.sharpText);

    emu.syncDCToCanvas(hdc);
    return getFontSize(hdc);
  });

  gdi32.register('GetTextExtentPoint32A', 4, () => {
    const hdc = emu.readArg(0);
    const strPtr = emu.readArg(1);
    const count = emu.readArg(2);
    const sizePtr = emu.readArg(3);

    const dc = emu.getDC(hdc);
    if (!dc) return 0;

    const text = readTextA(emu, hdc, strPtr, count);

    const font = getDCFont(emu, hdc);
    const w = measureTextWidth(dc.ctx, font, text);
    emu.memory.writeU32(sizePtr, w);
    emu.memory.writeU32(sizePtr + 4, getFontSize(hdc));
    return 1;
  });

  gdi32.register('GetTextExtentPointA', 4, () => {
    const hdc = emu.readArg(0);
    const strPtr = emu.readArg(1);
    const count = emu.readArg(2);
    const sizePtr = emu.readArg(3);
    if (sizePtr) {
      const fontSize = getFontSize(hdc);
      const dc = emu.getDC(hdc);
      if (dc) {
        const font = getDCFont(emu, hdc);
        emu.memory.writeU32(sizePtr, measureTextWidth(dc.ctx, font, readTextA(emu, hdc, strPtr, count)));
      } else {
        emu.memory.writeU32(sizePtr, count * 7);
      }
      emu.memory.writeU32(sizePtr + 4, fontSize);
    }
    return 1;
  });

  const createFont = (font: GdiFont): number => {
    void loadPixelFonts(codePageOfCharset(font.charset)); // ready by the time it is drawn with
    return emu.handles.alloc('font', font);
  };

  // CreateFontA(nHeight, nWidth, nEsc, nOrient, fnWeight, fdwItalic,
  //             fdwUnderline, fdwStrikeOut, fdwCharSet, fdwOutputPrecision,
  //             fdwClipPrecision, fdwQuality, fdwPitchAndFamily, lpszFace)
  gdi32.register('CreateFontA', 14, () => {
    const height = emu.readArg(0) | 0;
    const weight = emu.readArg(4) | 0;
    const italic = !!emu.readArg(5);
    const underline = !!emu.readArg(6);
    const strikeout = !!emu.readArg(7);
    const charset = emu.readArg(8) & 0xFF;
    const facePtr = emu.readArg(13);
    const faceName = facePtr ? emu.memory.readCString(facePtr) : 'Tahoma';
    return createFont({ height, weight, italic, underline, strikeout, charset, faceName });
  });

  gdi32.register('CreateFontW', 14, () => {
    const height = emu.readArg(0) | 0;
    const weight = emu.readArg(4) | 0;
    const italic = !!emu.readArg(5);
    const underline = !!emu.readArg(6);
    const strikeout = !!emu.readArg(7);
    const charset = emu.readArg(8) & 0xFF;
    const facePtr = emu.readArg(13);
    const faceName = facePtr ? emu.memory.readUTF16String(facePtr) : 'Tahoma';
    return createFont({ height, weight, italic, underline, strikeout, charset, faceName });
  });

  // LOGFONTA: lfHeight LONG @0, lfWidth @4, lfEscapement @8, lfOrientation @12,
  // lfWeight LONG @16, lfItalic BYTE @20, lfUnderline @21, lfStrikeOut @22,
  // lfCharSet @23, ... lfFaceName[32] @28.
  gdi32.register('CreateFontIndirectA', 1, () => {
    const ptr = emu.readArg(0);
    const height = emu.memory.readI32(ptr);
    const weight = emu.memory.readI32(ptr + 16);
    const italic = emu.memory.readU8(ptr + 20) !== 0;
    const underline = emu.memory.readU8(ptr + 21) !== 0;
    const strikeout = emu.memory.readU8(ptr + 22) !== 0;
    const charset = emu.memory.readU8(ptr + 23);
    const faceName = emu.memory.readCString(ptr + 28);
    return createFont({ height, weight, italic, underline, strikeout, charset, faceName });
  });

  gdi32.register('CreateFontIndirectW', 1, () => {
    const ptr = emu.readArg(0);
    const height = emu.memory.readI32(ptr);
    const weight = emu.memory.readI32(ptr + 16);
    const italic = emu.memory.readU8(ptr + 20) !== 0;
    const underline = emu.memory.readU8(ptr + 21) !== 0;
    const strikeout = emu.memory.readU8(ptr + 22) !== 0;
    const charset = emu.memory.readU8(ptr + 23);
    const faceName = emu.memory.readUTF16String(ptr + 28);
    return createFont({ height, weight, italic, underline, strikeout, charset, faceName });
  });

  const textExtentW = () => {
    const hdc = emu.readArg(0);
    const strPtr = emu.readArg(1);
    const count = emu.readArg(2);
    const sizePtr = emu.readArg(3);
    if (sizePtr) {
      const dc = emu.getDC(hdc);
      const fontSize = getFontSize(hdc);
      if (dc) {
        let text = '';
        for (let i = 0; i < count; i++) text += String.fromCharCode(emu.memory.readU16(strPtr + i * 2));
        emu.memory.writeU32(sizePtr, measureTextWidth(dc.ctx, getDCFont(emu, hdc), text));
        emu.memory.writeU32(sizePtr + 4, fontSize);
      } else {
        emu.memory.writeU32(sizePtr, count * Math.ceil(fontSize * 0.6));
        emu.memory.writeU32(sizePtr + 4, fontSize);
      }
    }
    return 1;
  };
  gdi32.register('GetTextExtentPointW', 4, textExtentW);
  gdi32.register('GetTextExtentPoint32W', 4, textExtentW);

  gdi32.register('GetTextExtentExPointA', 7, () => {
    const hdc = emu.readArg(0);
    const strPtr = emu.readArg(1);
    const count = emu.readArg(2);
    const maxExtent = emu.readArg(3);
    const fitPtr = emu.readArg(4);
    const dxPtr = emu.readArg(5);
    const sizePtr = emu.readArg(6);
    const dc = emu.getDC(hdc);
    const fontSize = getFontSize(hdc);
    let totalW = 0;
    let fit = 0;
    if (dc) {
      applyFont(dc.ctx, getDCFont(emu, hdc));
      for (let i = 0; i < count; i++) {
        totalW = Math.ceil(dc.ctx.measureText(readTextA(emu, hdc, strPtr, i + 1)).width);
        if (dxPtr) emu.memory.writeU32(dxPtr + i * 4, totalW);
        if (maxExtent === 0 || totalW <= maxExtent) fit = i + 1;
      }
    } else {
      const charW = Math.ceil(fontSize * 0.6);
      for (let i = 0; i < count; i++) {
        totalW = (i + 1) * charW;
        if (dxPtr) emu.memory.writeU32(dxPtr + i * 4, totalW);
        if (maxExtent === 0 || totalW <= maxExtent) fit = i + 1;
      }
    }
    if (fitPtr) emu.memory.writeU32(fitPtr, fit);
    if (sizePtr) {
      emu.memory.writeU32(sizePtr, totalW);
      emu.memory.writeU32(sizePtr + 4, fontSize);
    }
    return 1;
  });

  // GetCharacterPlacementW(dc, text, count, extent, GCP_RESULTS, flags): characters from left to right, without glyph numbers of a font
  gdi32.register('GetCharacterPlacementW', 6, () => {
    const GCP_MAXEXTENT = 0x00100000, OUT_STRING = 4, ORDER = 8, DX = 12, CARET = 16, GLYPHS = 24, COUNT = 28, FIT = 32;
    const [hdc, text, length, extent, results, flags] = [0, 1, 2, 3, 4, 5].map(i => emu.readArg(i)), { memory } = emu;
    const count = results ? Math.min(length, memory.readU32(results + COUNT)) : length;
    const ends = emu.allocHeap(count * 4 + 12), fitAt = ends + count * 4, sizeAt = fitAt + 4;
    emu.callApi('GDI32.DLL:GetTextExtentExPointW', hdc, text, count, flags & GCP_MAXEXTENT ? extent : 0, fitAt, ends, sizeAt);
    const [fit, width, height] = [0, 4, 8].map(at => memory.readU32(fitAt + at));
    const fields = results ? [OUT_STRING, ORDER, DX, CARET, GLYPHS].map(at => memory.readU32(results + at)) : [];
    for (let i = 0; results && i < count; i++) {
      const [out, order, dx, caret, glyphs] = fields, start = i ? memory.readU32(ends + i * 4 - 4) : 0, char = memory.readU16(text + i * 2);
      if (out) memory.writeU16(out + i * 2, char);
      if (order) memory.writeU32(order + i * 4, i);
      if (dx) memory.writeU32(dx + i * 4, memory.readU32(ends + i * 4) - start);
      if (caret) memory.writeU32(caret + i * 4, start);
      if (glyphs) memory.writeU16(glyphs + i * 2, char);
    }
    if (results) { memory.writeU32(results + COUNT, count); memory.writeU32(results + FIT, fit); }
    emu.callApi('KERNEL32.DLL:HeapFree', 0, 0, ends);
    return ((height & 0xFFFF) << 16 | (width & 0xFFFF)) >>> 0;
  });

  gdi32.register('GetTextExtentExPointW', 7, () => {
    const hdc = emu.readArg(0);
    const strPtr = emu.readArg(1);
    const count = emu.readArg(2);
    const maxExtent = emu.readArg(3);
    const fitPtr = emu.readArg(4);
    const dxPtr = emu.readArg(5);
    const sizePtr = emu.readArg(6);
    const dc = emu.getDC(hdc);
    const fontSize = getFontSize(hdc);
    let totalW = 0;
    let fit = 0;
    if (dc) {
      applyFont(dc.ctx, getDCFont(emu, hdc));
      for (let i = 0; i < count; i++) {
        let s = '';
        for (let j = 0; j <= i; j++) s += String.fromCharCode(emu.memory.readU16(strPtr + j * 2));
        totalW = Math.ceil(dc.ctx.measureText(s).width);
        if (dxPtr) emu.memory.writeU32(dxPtr + i * 4, totalW);
        if (maxExtent === 0 || totalW <= maxExtent) fit = i + 1;
      }
    } else {
      const charW = Math.ceil(fontSize * 0.6);
      for (let i = 0; i < count; i++) {
        totalW = (i + 1) * charW;
        if (dxPtr) emu.memory.writeU32(dxPtr + i * 4, totalW);
        if (maxExtent === 0 || totalW <= maxExtent) fit = i + 1;
      }
    }
    if (fitPtr) emu.memory.writeU32(fitPtr, fit);
    if (sizePtr) {
      emu.memory.writeU32(sizePtr, totalW);
      emu.memory.writeU32(sizePtr + 4, fontSize);
    }
    return 1;
  });

  gdi32.register('SetTextCharacterExtra', 2, () => { // (hdc, pixels)
    const dc = emu.getDC(emu.readArg(0)), before = dc?.textCharExtra ?? 0;
    if (dc) dc.textCharExtra = emu.readArg(1) | 0;
    return before;
  });
  gdi32.register('GetTextCharacterExtra', 1, () => emu.getDC(emu.readArg(0))?.textCharExtra ?? 0);
  gdi32.register('SetTextJustification', 3, () => 1);
  gdi32.register('GetNearestColor', 2, () => emu.readArg(1)); // return the color as-is
  gdi32.register('TranslateCharsetInfo', 3, () => 0); // fail
  gdi32.register('GetFontAssocStatus', 1, () => 0); // no font association


  gdi32.register('GetTextFaceA', 3, () => { // (hdc, size, buffer); the length includes the final zero
    const size = emu.readArg(1), buffer = emu.readArg(2), name = encodeMBCS(getDCFont(emu, emu.readArg(0)).faceName);
    if (!buffer) return name.length + 1;
    if (size <= 0) return 0;
    const part = name.subarray(0, size - 1);
    emu.memory.copyFrom(buffer, Uint8Array.of(...part, 0));
    return part.length + 1;
  });
  gdi32.register('GetRasterizerCaps', 2, () => { // RASTERIZER_STATUS: size, flags, language
    const at = emu.readArg(0), TT_AVAILABLE = 1, TT_ENABLED = 2, LANG_ENGLISH_US = 0x409;
    emu.memory.writeU16(at, 6);
    emu.memory.writeU16(at + 2, TT_AVAILABLE | TT_ENABLED);
    emu.memory.writeU16(at + 4, LANG_ENGLISH_US);
    return 1;
  });

  gdi32.register('GetTextFaceW', 3, () => {
    const size = emu.readArg(1), buffer = emu.readArg(2), name = getDCFont(emu, emu.readArg(0)).faceName;
    if (!buffer) return name.length + 1;
    if (size <= 0) return 0;
    emu.memory.writeUTF16String(buffer, name.slice(0, size - 1));
    return Math.min(name.length + 1, size);
  });

  gdi32.register('StartDocA', 2, () => 1);
  gdi32.register('StartDocW', 2, () => 1);
  gdi32.register('SetAbortProc', 2, () => 1);
  gdi32.register('StartPage', 1, () => 1);
  gdi32.register('EndPage', 1, () => 1);
  gdi32.register('EndDoc', 1, () => 1);
}
