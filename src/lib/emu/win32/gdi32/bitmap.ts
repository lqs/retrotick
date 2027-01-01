import { brushFill, brushPixels, combineRop3 } from './brush-fill';
import type { Emulator } from '../../emulator';
import { toCanvasPoint } from './dc-state';
import type { BitmapInfo } from './types';
import {
  SRCCOPY, NOTSRCCOPY, SRCPAINT, SRCAND, SRCINVERT, BLACKNESS, WHITENESS, DSTINVERT,
  DSNA, PSDPXAX,
  DIB_PAL_COLORS,
} from '../types';
import type { DCInfo } from './types';
import { SYSTEM_PALETTE } from '../../device-palette';
import { colorToCSS, disableSmoothing } from './_helpers';
import { decodeDib } from '../../../pe/decode-dib';
import { decodeDibRow, readMasks, strideOf, packedDib } from './dib-pixels';
import { dcPutImageData, syncDibToCanvas } from '../../emu-window';
import { convertedPixels } from './monochrome';
import { dibColors } from './dib-colors';
import { drawWithRop2, rectBounds, rop3ToRop2, R2_COPYPEN, R2_NOT } from '../../gdi-rop2';
import { stretchBlt } from '../../stretch';

/** Colors of a one-bit bitmap */
const MONO_COLORS = [0x000000, 0xFFFFFF];
const SIZEOF_BITMAPCOREHEADER = 12;

export function registerBitmap(emu: Emulator): void {
  const gdi32 = emu.registerDll('GDI32.DLL');

  gdi32.register('CreateCompatibleBitmap', 3, () => {
    const _hdc = emu.readArg(0);
    const width = emu.readArg(1);
    const height = emu.readArg(2);
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d')!;
    disableSmoothing(ctx);
    const bmp: BitmapInfo = { width: w, height: h, canvas, ctx };
    return emu.handles.alloc('bitmap', bmp);
  });

  // CreateDiscardableBitmap is same as CreateCompatibleBitmap
  gdi32.register('CreateDiscardableBitmap', 3, () => {
    const _hdc = emu.readArg(0);
    const width = Math.max(1, emu.readArg(1));
    const height = Math.max(1, emu.readArg(2));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d')!;
    disableSmoothing(ctx);
    const bmp: BitmapInfo = { width, height, canvas, ctx };
    return emu.handles.alloc('bitmap', bmp);
  });

  const createBitmap = (columns: number, lines: number, nPlanes: number, nBitCount: number, bits: number) => {
    const width = Math.max(1, columns);
    const height = Math.max(1, lines);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d')!;
    disableSmoothing(ctx);
    const monochrome = (nPlanes === 1 && nBitCount === 1);
    if (bits && nPlanes === 1) {
      const stride = Math.ceil(width * nBitCount / 16) * 2, raw = emu.memory.slice(bits, stride * height);
      const image = ctx.createImageData(width, height);
      for (let y = 0; y < height; y++) decodeDibRow(raw, y * stride, 0, width, nBitCount, undefined, monochrome ? MONO_COLORS : [...SYSTEM_PALETTE], image.data, y * width * 4);
      ctx.putImageData(image, 0, 0);
    }
    return emu.handles.alloc('bitmap', { width, height, canvas, ctx, monochrome });
  };
  gdi32.register('CreateBitmap', 5, () => createBitmap(emu.readArg(0), emu.readArg(1), emu.readArg(2), emu.readArg(3), emu.readArg(4)));
  gdi32.register('CreateBitmapIndirect', 1, () => { // BITMAP: type, width, height, bytes per line, planes, bits per pixel, bits
    const at = emu.readArg(0), { memory } = emu;
    return createBitmap(memory.readI32(at + 4), memory.readI32(at + 8), memory.readU16(at + 16), memory.readU16(at + 18), memory.readU32(at + 20));
  });

  gdi32.register('CreateDIBSection', 6, () => {
    const _hdc = emu.readArg(0);
    const bmiPtr = emu.readArg(1);
    const _usage = emu.readArg(2);
    const bitsPtr = emu.readArg(3);

    // Read BITMAPINFOHEADER
    const rawHeight = emu.memory.readI32(bmiPtr + 8);
    const width = Math.abs(emu.memory.readI32(bmiPtr + 4));
    const height = Math.abs(rawHeight);
    const bpp = emu.memory.readU16(bmiPtr + 14);
    const w = Math.max(1, width);
    const h = Math.max(1, height);

    // Allocate pixel buffer in emulated memory (stride aligned to 4 bytes)
    const stride = Math.floor((w * bpp + 31) / 32) * 4;
    const bufSize = stride * h;
    const pixelBuf = emu.allocHeap(bufSize);
    if (bitsPtr) emu.memory.writeU32(bitsPtr, pixelBuf);

    // Capture the color table for paletted DIBs (follows the header)
    let dibColorTable: number[] | undefined;
    if (bpp <= 8) dibColorTable = dibColors(emu, _hdc, bmiPtr, _usage);

    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d')!;
    disableSmoothing(ctx);
    const bmp: BitmapInfo = {
      width: w, height: h, canvas, ctx,
      dibBitsPtr: pixelBuf, dibBpp: bpp, dibTopDown: rawHeight < 0, dibColorTable,
      dibMasks: bpp === 16 ? readMasks(emu.memory, bmiPtr) : undefined,
    };
    return emu.handles.alloc('bitmap', bmp);
  });

  /** The entries of a DIB section's color table that a call is about: (hdc, first, count, RGBQUADs) */
  const colorEntries = (change: boolean) => () => {
    const table = emu.handles.get<BitmapInfo>(emu.getDC(emu.readArg(0))?.selectedBitmap ?? 0)?.dibColorTable;
    const first = emu.readArg(1), at = emu.readArg(3);
    if (!table) return 0;
    const count = Math.max(0, Math.min(emu.readArg(2), table.length - first));
    for (let i = 0; i < count; i++) {
      if (change) table[first + i] = emu.memory.readU32(at + i * 4) & 0xFFFFFF;
      else emu.memory.writeU32(at + i * 4, table[first + i]);
    }
    return count;
  };
  gdi32.register('GetDIBColorTable', 4, colorEntries(false));
  gdi32.register('SetDIBColorTable', 4, colorEntries(true));

  gdi32.register('CreateDIBitmap', 6, () => {
    // CreateDIBitmap(hdc, lpbmih, fdwInit, lpbInit, lpbmi, fuUsage)
    const _hdc = emu.readArg(0);
    const bmihPtr = emu.readArg(1);
    const fdwInit = emu.readArg(2);
    const lpbInit = emu.readArg(3);
    const lpbmi = emu.readArg(4);
    const _fuUsage = emu.readArg(5);

    const CBM_INIT = 0x4;
    if ((fdwInit & CBM_INIT) && lpbInit && lpbmi) {
      const { width, height, canvas, ctx } = decodeDib(packedDib(emu, lpbmi, lpbInit, dibColors(emu, _hdc, lpbmi, _fuUsage), _fuUsage === DIB_PAL_COLORS));
      return emu.handles.alloc('bitmap', { width, height, canvas, ctx });
    }
    let width = 1, height = 1;
    if (bmihPtr) {
      const core = emu.memory.readU32(bmihPtr) === SIZEOF_BITMAPCOREHEADER;
      width = Math.max(1, core ? emu.memory.readU16(bmihPtr + 4) : Math.abs(emu.memory.readI32(bmihPtr + 4)));
      height = Math.max(1, core ? emu.memory.readU16(bmihPtr + 6) : Math.abs(emu.memory.readI32(bmihPtr + 8)));
    }
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d')!;
    disableSmoothing(ctx);
    return emu.handles.alloc('bitmap', { width, height, canvas, ctx });
  });

  gdi32.register('SetDIBitsToDevice', 12, () => {
    const hdc = emu.readArg(0);
    const xDest = emu.readArg(1) | 0;
    const yDest = emu.readArg(2) | 0;
    const width = emu.readArg(3);
    const height = emu.readArg(4);
    const xSrc = emu.readArg(5) | 0;
    const ySrc = emu.readArg(6) | 0;
    const startScan = emu.readArg(7);
    const numScans = emu.readArg(8);
    const bitsPtr = emu.readArg(9);
    const bmiPtr = emu.readArg(10);
    const fuUsage = emu.readArg(11);  // DIB_RGB_COLORS=0, DIB_PAL_COLORS=1

    const dc = emu.getDC(hdc);
    if (!dc || !bitsPtr || !bmiPtr) return 0;

    // Read BITMAPINFOHEADER
    const biWidth = Math.abs(emu.memory.readI32(bmiPtr + 4));
    const biHeight = emu.memory.readI32(bmiPtr + 8);
    const biBitCount = emu.memory.readU16(bmiPtr + 14);
    const isBottomUp = biHeight > 0;
    const absHeight = Math.abs(biHeight);

    const masks = readMasks(emu.memory, bmiPtr);
    if (!masks) return 0;

    const paddedRow = strideOf(biWidth, biBitCount), colors = dibColors(emu, hdc, bmiPtr, fuUsage);
    const drawW = Math.min(width, biWidth - xSrc);
    const drawH = Math.min(height, absHeight);
    if (drawW <= 0 || drawH <= 0) return 0;

    const imgData = dc.ctx.createImageData(drawW, drawH);
    const px = imgData.data;

    // For each output row y (0 = top of output):
    // Bottom-up: output y=0 is the top -> scan line (ySrc + height - 1)
    //            output y=height-1 is the bottom -> scan line ySrc
    // Top-down:  output y=0 -> scan ySrc, output y=height-1 -> scan (ySrc + height - 1)
    // Buffer: row 0 in data = scan startScan, row N = scan startScan + N

    for (let y = 0; y < drawH; y++) {
      const scanLine = isBottomUp ? (ySrc + drawH - 1 - y) : (ySrc + y);
      const bufferRow = scanLine - startScan;
      if (bufferRow < 0 || bufferRow >= numScans) continue;

      const rowStart = bitsPtr + bufferRow * paddedRow;

      decodeDibRow(emu.memory.slice(rowStart, paddedRow), 0, xSrc, drawW, biBitCount, masks, colors, px, y * drawW * 4);
    }

    dcPutImageData(dc, imgData, xDest, yDest);
    emu.syncDCToCanvas(hdc);
    return drawH;
  });

  // Decode a region of a packed DIB (BITMAPINFO + bits in guest memory) into
  // an ImageData. xSrc/ySrc/w/h are in image coordinates (y=0 at top).
  function decodeDibRegion(
    hdc: number, dc: DCInfo, bmiPtr: number, bitsPtr: number, fuUsage: number,
    xSrc: number, ySrc: number, w: number, h: number,
  ): ImageData | null {
    const biWidth = Math.abs(emu.memory.readI32(bmiPtr + 4));
    const biHeight = emu.memory.readI32(bmiPtr + 8);
    const biBitCount = emu.memory.readU16(bmiPtr + 14);
    const isBottomUp = biHeight > 0;
    const absHeight = Math.abs(biHeight);
    const masks = readMasks(emu.memory, bmiPtr);
    if (!masks) return null;

    const paddedRow = strideOf(biWidth, biBitCount), colors = dibColors(emu, hdc, bmiPtr, fuUsage);
    const drawW = Math.min(w, biWidth - xSrc);
    const drawH = Math.min(h, absHeight - ySrc);
    if (drawW <= 0 || drawH <= 0) return null;

    const imgData = dc.ctx.createImageData(drawW, drawH);
    const px = imgData.data;
    for (let y = 0; y < drawH; y++) {
      const imageRow = ySrc + y; // y=0 at top of image
      const dataRow = isBottomUp ? (absHeight - 1 - imageRow) : imageRow;
      const rowStart = bitsPtr + dataRow * paddedRow;
      decodeDibRow(emu.memory.slice(rowStart, paddedRow), 0, xSrc, drawW, biBitCount, masks, colors, px, y * drawW * 4);
    }
    return imgData;
  }

  // StretchDIBits(hdc, xDest, yDest, DestW, DestH, xSrc, ySrc, SrcW, SrcH, lpBits, lpbmi, iUsage, rop)
  // Note: xSrc/ySrc are in DIB coordinates with the origin at the lower-left.
  gdi32.register('StretchDIBits', 13, () => {
    const hdc = emu.readArg(0);
    const xDest = emu.readArg(1) | 0;
    const yDest = emu.readArg(2) | 0;
    const destW = emu.readArg(3) | 0;
    const destH = emu.readArg(4) | 0;
    const xSrc = emu.readArg(5) | 0;
    const ySrcDib = emu.readArg(6) | 0;
    // Where only one of the two sizes is negative the picture is mirrored
    const signedW = emu.readArg(7) | 0, signedH = emu.readArg(8) | 0;
    const srcW = Math.abs(signedW), srcH = Math.abs(signedH);
    const bitsPtr = emu.readArg(9);
    const bmiPtr = emu.readArg(10);
    const fuUsage = emu.readArg(11), rop = emu.readArg(12) || SRCCOPY;

    const dc = emu.getDC(hdc);
    if (!dc || !bitsPtr || !bmiPtr || !destW || !destH || !srcW || !srcH) return 0;

    // Convert the lower-left-origin source Y to a top-origin Y
    const absHeight = Math.abs(emu.memory.readI32(bmiPtr + 8));
    const ySrcTop = absHeight - ySrcDib - srcH;
    const img = decodeDibRegion(hdc, dc, bmiPtr, bitsPtr, fuUsage, xSrc, Math.max(0, ySrcTop), srcW, srcH);
    if (!img) return 0;

    if (img.width === destW && img.height === destH && signedW > 0 && signedH > 0 && rop === SRCCOPY) {
      dcPutImageData(dc, img, xDest, yDest);
    } else {
      const tmp = new OffscreenCanvas(img.width, img.height);
      tmp.getContext('2d')!.putImageData(img, 0, 0);
      const mirrored = (size: number, signed: number) => ({ start: signed < 0 ? size - 1 : 0, size: signed < 0 ? -size : size });
      const across = mirrored(img.width, signedW), down = mirrored(img.height, signedH);
      stretchBlt(dc, { x: xDest, y: yDest, width: destW, height: destH }, tmp, { x: across.start, y: down.start, width: across.size, height: down.size }, rop);
    }
    emu.syncDCToCanvas(hdc);
    return img.height;
  });

  gdi32.register('BitBlt', 9, () => {
    const hdcDest = emu.readArg(0);
    let xDst = emu.readArg(1) | 0;
    let yDst = emu.readArg(2) | 0;
    let width = emu.readArg(3);
    let height = emu.readArg(4);
    const hdcSrc = emu.readArg(5);
    const xSrc = emu.readArg(6) | 0;
    const ySrc = emu.readArg(7) | 0;
    const rop = emu.readArg(8);
    const dstDC = emu.getDC(hdcDest);
    if (!dstDC) return 0;
    if (width <= 0 || height <= 0 || width > 16384 || height > 16384) return 1;

    if (rop === BLACKNESS) {
      dstDC.ctx.fillStyle = '#000';
      dstDC.ctx.fillRect(xDst, yDst, width, height);
      emu.syncDCToCanvas(hdcDest);
      return 1;
    }
    if (rop === WHITENESS) {
      dstDC.ctx.fillStyle = '#fff';
      dstDC.ctx.fillRect(xDst, yDst, width, height);
      emu.syncDCToCanvas(hdcDest);
      return 1;
    }

    const srcDC = emu.getDC(hdcSrc);
    if (!srcDC) return 0;

    // DIB sections share storage with the app — pull any direct pixel writes
    // into the working canvases before reading them.
    syncDibToCanvas(emu, srcDC);
    syncDibToCanvas(emu, dstDC);

    const src = toCanvasPoint(srcDC, xSrc, ySrc);
    // Where the source has no pixels, those of the destination stay
    const left = Math.max(0, -src.x), top = Math.max(0, -src.y);
    width = Math.min(width, srcDC.canvas.width - src.x) - left;
    height = Math.min(height, srcDC.canvas.height - src.y) - top;
    if (width <= 0 || height <= 0) return 1;
    xDst += left;
    yDst += top;
    src.x += left;
    src.y += top;
    const srcBmp = emu.handles.get<BitmapInfo>(srcDC.selectedBitmap);
    const mixed = !!srcBmp?.monochrome !== !!dstDC.monochrome;
    const getConvertedSrcData = (): ImageData => convertedPixels(srcDC, srcBmp, dstDC, src.x, src.y, width, height);

    // Helper: write result ImageData respecting canvas transforms
    const putResult = (imgData: ImageData) => {
      const tmp = new OffscreenCanvas(width, height);
      tmp.getContext('2d')!.putImageData(imgData, 0, 0);
      dstDC.ctx.drawImage(tmp, xDst, yDst);
    };

    // Helper: read destination pixels at transform-aware coordinates
    // getImageData() ignores canvas transforms, so we must apply them manually
    const getDstData = (): ImageData => {
      const t = dstDC.ctx.getTransform();
      const rawX = Math.round(t.e + xDst * t.a + yDst * t.c);
      const rawY = Math.round(t.f + xDst * t.b + yDst * t.d);
      return dstDC.ctx.getImageData(rawX, rawY, width, height);
    };

    if (rop === SRCCOPY) {
      if (mixed) {
        putResult(getConvertedSrcData());
      } else {
        dstDC.ctx.drawImage(srcDC.canvas, src.x, src.y, width, height, xDst, yDst, width, height);
      }
    } else if (rop === NOTSRCCOPY) {
      const srcData = getConvertedSrcData();
      const px = srcData.data;
      for (let i = 0; i < px.length; i += 4) {
        px[i] = 255 - px[i]; px[i + 1] = 255 - px[i + 1]; px[i + 2] = 255 - px[i + 2];
      }
      putResult(srcData);
    } else if (rop === SRCPAINT) {
      // dst |= src
      const srcData = getConvertedSrcData();
      const dstData = getDstData();
      for (let i = 0; i < srcData.data.length; i += 4) {
        dstData.data[i] |= srcData.data[i];
        dstData.data[i + 1] |= srcData.data[i + 1];
        dstData.data[i + 2] |= srcData.data[i + 2];
      }
      putResult(dstData);
    } else if (rop === SRCAND) {
      // dst &= src
      const srcData = getConvertedSrcData();
      const dstData = getDstData();
      for (let i = 0; i < srcData.data.length; i += 4) {
        dstData.data[i] &= srcData.data[i];
        dstData.data[i + 1] &= srcData.data[i + 1];
        dstData.data[i + 2] &= srcData.data[i + 2];
      }
      putResult(dstData);
    } else if (rop === SRCINVERT) {
      // dst ^= src
      const srcData = getConvertedSrcData();
      const dstData = getDstData();
      for (let i = 0; i < srcData.data.length; i += 4) {
        dstData.data[i] ^= srcData.data[i];
        dstData.data[i + 1] ^= srcData.data[i + 1];
        dstData.data[i + 2] ^= srcData.data[i + 2];
      }
      putResult(dstData);
    } else if (rop === DSNA) {
      // dst &= ~src (used as step 2 of the classic mask-blt transparency idiom)
      const srcData = getConvertedSrcData();
      const dstData = getDstData();
      for (let i = 0; i < srcData.data.length; i += 4) {
        dstData.data[i] &= ~srcData.data[i];
        dstData.data[i + 1] &= ~srcData.data[i + 1];
        dstData.data[i + 2] &= ~srcData.data[i + 2];
      }
      putResult(dstData);
    } else if (rop === PSDPXAX) {
      // Ternary ROP 0x00B8074A "PSDPxax": result = P ^ (S & (D ^ P)).
      // Per bit: src=0 → pattern (brush), src=1 → dest. (mono→color applied to
      // the source first, so a black/white mask yields S=0x00/0xFF channels.)
      const srcData = getConvertedSrcData();
      const dstData = getDstData();
      const brush = emu.getBrush(dstDC.selectedBrush);
      const patColor = brush ? brush.color : 0;
      const pR = patColor & 0xFF, pG = (patColor >> 8) & 0xFF, pB = (patColor >> 16) & 0xFF;
      const sp = srcData.data, dp = dstData.data;
      for (let i = 0; i < sp.length; i += 4) {
        dp[i]     = pR ^ (sp[i]     & (dp[i]     ^ pR));
        dp[i + 1] = pG ^ (sp[i + 1] & (dp[i + 1] ^ pG));
        dp[i + 2] = pB ^ (sp[i + 2] & (dp[i + 2] ^ pB));
      }
      putResult(dstData);
    } else {
      const data = getDstData();
      combineRop3(rop, brushPixels(dstDC, emu.getBrush(dstDC.selectedBrush), xDst, yDst, data.width, data.height), getConvertedSrcData().data, data.data);
      putResult(data);
    }

    emu.syncDCToCanvas(hdcDest);
    return 1;
  });

  gdi32.register('GdiFlush', 0, () => 1); // TRUE
  gdi32.register('GdiSetBatchLimit', 1, () => 20); // return previous limit
  gdi32.register('GetSystemPaletteUse', 1, () => 1); // SYSPAL_STATIC
  gdi32.register('SetSystemPaletteUse', 2, () => 1); // prev value
  // StretchBlt(hdcDest, x, y, width, height, hdcSrc, x, y, width, height, rop)
  gdi32.register('StretchBlt', 11, () => {
    const hdcDest = emu.readArg(0), dstDC = emu.getDC(hdcDest), srcDC = emu.getDC(emu.readArg(5));
    if (!dstDC || !srcDC) return 0;
    const areaArg = (index: number) => {
      const [x, y, width, height] = [0, 1, 2, 3].map(i => emu.readArg(index + i) | 0);
      return { x, y, width, height };
    };
    const from = areaArg(6);
    syncDibToCanvas(emu, srcDC);
    syncDibToCanvas(emu, dstDC);
    const source = { ...from, ...toCanvasPoint(srcDC, from.x, from.y) }, bitmap = emu.handles.get<BitmapInfo>(srcDC.selectedBitmap);
    let { canvas } = srcDC;
    if (!!bitmap?.monochrome !== !!dstDC.monochrome) {
      canvas = new OffscreenCanvas(srcDC.canvas.width, srcDC.canvas.height);
      (canvas.getContext('2d') as OffscreenCanvasRenderingContext2D).putImageData(convertedPixels(srcDC, bitmap, dstDC, 0, 0, canvas.width, canvas.height), 0, 0);
    }
    stretchBlt(dstDC, areaArg(1), canvas, source, emu.readArg(10));
    emu.syncDCToCanvas(hdcDest);
    return 1;
  });

  // MaskBlt(hdcDest, xDest, yDest, width, height, hdcSrc, xSrc, ySrc, hbmMask, xMask, yMask, rop)
  gdi32.register('MaskBlt', 12, () => 0);

  gdi32.register('PatBlt', 6, () => {
    const hdc = emu.readArg(0);
    const x = emu.readArg(1) | 0;
    const y = emu.readArg(2) | 0;
    const w = emu.readArg(3) | 0;
    const h = emu.readArg(4) | 0;
    const rop = emu.readArg(5);

    const dc = emu.getDC(hdc);
    if (!dc) return 0;

    if (rop === BLACKNESS) {
      dc.ctx.fillStyle = '#000';
      dc.ctx.fillRect(x, y, w, h);
    } else if (rop === WHITENESS) {
      dc.ctx.fillStyle = '#fff';
      dc.ctx.fillRect(x, y, w, h);
    } else if (rop === DSTINVERT) {
      drawWithRop2(dc, R2_NOT, () => dc.ctx.fillRect(x, y, w, h), rectBounds(x, y, w, h));
    } else {
      const brush = emu.getBrush(dc.selectedBrush);
      if (brush && !brush.isNull) {
        drawWithRop2(dc, rop3ToRop2(rop) || R2_COPYPEN, () => {
          dc.ctx.fillStyle = brushFill(dc, brush);
          dc.ctx.fillRect(x, y, w, h);
        }, rectBounds(x, y, w, h));
      }
    }

    emu.syncDCToCanvas(hdc);
    return 1;
  });
}
