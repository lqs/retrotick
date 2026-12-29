import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import { getClientSize } from './_helpers';
import {
  WM_PAINT, WM_ERASEBKGND, SIZEOF_PAINTSTRUCT, SYS_COLORS,
} from '../types';
import { drawEdge, type Rect } from './draw-edge';
import { drawFrameControl } from './frame-control';

const BF_ADJUST = 0x2000, DFCS_ADJUSTRECT = 0x2000;
const EDGE_WIDTH = 2;

export function registerPaint(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  // DC operations
  user32.register('GetDC', 1, () => {
    const hwnd = emu.readArg(0);
    const dc = emu.getWindowDC(hwnd);
    return dc;
  });

  user32.register('GetDCEx', 3, () => {
    const hwnd = emu.readArg(0);
    return emu.getWindowDC(hwnd);
  });

  user32.register('GetWindowDC', 1, () => {
    const hwnd = emu.readArg(0);
    return emu.getWindowDC(hwnd);
  });

  user32.register('ReleaseDC', 2, () => {
    const hwnd = emu.readArg(0);
    const hdc = emu.readArg(1);
    emu.releaseChildDC(hdc);
    // WS_CLIPCHILDREN: repaint child windows that may have been painted over
    const WS_CLIPCHILDREN = 0x02000000;
    if (hwnd === emu.mainWindow || hwnd === 0) {
      const wnd = emu.handles.get<WindowInfo>(hwnd || emu.mainWindow);
      if (wnd && (wnd.style & WS_CLIPCHILDREN) && wnd.childList && wnd.childList.length > 0) {
        emu.repaintChildWindows(hwnd || emu.mainWindow);
      }
    }
    return 1;
  });

  user32.register('BeginPaint', 2, () => {
    const hwnd = emu.readArg(0);
    const psPtr = emu.readArg(1);
    const hdc = emu.beginPaint(hwnd);
    // Validate the region (clear needsPaint)
    const wndBP = emu.handles.get<WindowInfo>(hwnd);
    const hadErase = wndBP?.needsErase ?? false;
    // needsPaint/painting are now cleared/set in emu.beginPaint()

    // Fill PAINTSTRUCT
    emu.memory.writeU32(psPtr, hdc);       // hdc
    emu.memory.writeU32(psPtr + 4, hadErase ? 1 : 0); // fErase
    // rcPaint — client area dimensions
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    const cs = wnd ? getClientSize(wnd.style, wnd.hMenu !== 0, wnd.width, wnd.height) : { cw: 0, ch: 0 };
    emu.memory.writeU32(psPtr + 8, 0);     // left
    emu.memory.writeU32(psPtr + 12, 0);    // top
    emu.memory.writeU32(psPtr + 16, cs.cw);  // right
    emu.memory.writeU32(psPtr + 20, cs.ch);  // bottom
    emu.memory.writeU32(psPtr + 24, 0);    // fRestore
    emu.memory.writeU32(psPtr + 28, 0);    // fIncUpdate
    // rgbReserved (32 bytes of zero)
    for (let i = 32; i < SIZEOF_PAINTSTRUCT; i++) emu.memory.writeU8(psPtr + i, 0);

    return hdc;
  });

  user32.register('EndPaint', 2, () => {
    const hwnd = emu.readArg(0);
    const _psPtr = emu.readArg(1);
    emu.endPaint(hwnd, 0);
    return 1;
  });

  user32.register('InvalidateRect', 3, () => {
    const hwnd = emu.readArg(0);
    const _rectPtr = emu.readArg(1);
    const erase = emu.readArg(2);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (wnd && !wnd.painting) {
      wnd.needsPaint = true;
      if (erase) wnd.needsErase = true;
    }
    return 1;
  });

  user32.register('ValidateRect', 2, () => {
    const hwnd = emu.readArg(0);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (wnd) {
      wnd.needsPaint = false;
      wnd.needsErase = false;
    }
    return 1;
  });

  // FillRect (USER32, not GDI32)
  user32.register('FillRect', 3, () => {
    const hdc = emu.readArg(0);
    const rectPtr = emu.readArg(1);
    const hBrush = emu.readArg(2);

    const dc = emu.getDC(hdc);
    if (!dc) return 0;

    const left = emu.memory.readI32(rectPtr);
    const top = emu.memory.readI32(rectPtr + 4);
    const right = emu.memory.readI32(rectPtr + 8);
    const bottom = emu.memory.readI32(rectPtr + 12);

    // FillRect supports system color index + 1 as hBrush (e.g. COLOR_BTNFACE+1 = 16)
    let color: number | null = null;
    if (hBrush > 0 && hBrush <= 30) {
      color = SYS_COLORS[hBrush - 1] ?? null;
    }
    if (color === null) {
      const brush = emu.getBrush(hBrush);
      if (brush && !brush.isNull) color = brush.color;
    }
    if (color !== null) {
      const r = color & 0xFF;
      const g = (color >> 8) & 0xFF;
      const b = (color >> 16) & 0xFF;
      dc.ctx.fillStyle = `rgb(${r},${g},${b})`;
      dc.ctx.fillRect(left, top, right - left, bottom - top);
      emu.syncDCToCanvas(hdc);
    }
    return 1;
  });

  user32.register('FrameRect', 3, () => {
    const hdc = emu.readArg(0);
    const rectPtr = emu.readArg(1);
    const hBrush = emu.readArg(2);

    const dc = emu.getDC(hdc);
    if (!dc) return 0;

    const left = emu.memory.readI32(rectPtr);
    const top = emu.memory.readI32(rectPtr + 4);
    const right = emu.memory.readI32(rectPtr + 8);
    const bottom = emu.memory.readI32(rectPtr + 12);

    const brush = emu.getBrush(hBrush);
    if (brush && !brush.isNull) {
      const r = brush.color & 0xFF;
      const g = (brush.color >> 8) & 0xFF;
      const b = (brush.color >> 16) & 0xFF;
      dc.ctx.strokeStyle = `rgb(${r},${g},${b})`;
      dc.ctx.lineWidth = 1;
      dc.ctx.strokeRect(left + 0.5, top + 0.5, right - left - 1, bottom - top - 1);
      emu.syncDCToCanvas(hdc);
    }
    return 1;
  });

  user32.register('InvertRect', 2, () => {
    const hdc = emu.readArg(0);
    const rectPtr = emu.readArg(1);

    const dc = emu.getDC(hdc);
    if (!dc) return 0;

    const left = emu.memory.readI32(rectPtr);
    const top = emu.memory.readI32(rectPtr + 4);
    const right = emu.memory.readI32(rectPtr + 8);
    const bottom = emu.memory.readI32(rectPtr + 12);

    const w = right - left, h = bottom - top;
    if (w > 0 && h > 0) {
      const imgData = dc.ctx.getImageData(left, top, w, h);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        d[i] = 255 - d[i]; d[i+1] = 255 - d[i+1]; d[i+2] = 255 - d[i+2];
      }
      dc.ctx.putImageData(imgData, left, top);
      emu.syncDCToCanvas(hdc);
    }
    return 1;
  });

  const readRect = (address: number): Rect => ({
    left: emu.memory.readI32(address), top: emu.memory.readI32(address + 4),
    right: emu.memory.readI32(address + 8), bottom: emu.memory.readI32(address + 12),
  });
  const writeRect = (address: number, r: Rect): void =>
    [r.left, r.top, r.right, r.bottom].forEach((value, i) => emu.memory.writeU32(address + i * 4, value >>> 0));

  user32.register('DrawEdge', 4, () => {
    const hdc = emu.readArg(0);
    const rectPtr = emu.readArg(1);
    const flags = emu.readArg(3);
    const dc = emu.getDC(hdc);
    if (!dc) return 0;
    const inner = drawEdge(dc.ctx, readRect(rectPtr), emu.readArg(2), flags);
    if (flags & BF_ADJUST) writeRect(rectPtr, inner);
    emu.syncDCToCanvas(hdc);
    return 1;
  });

  user32.register('DrawFrameControl', 4, () => {
    const hdc = emu.readArg(0);
    const rectPtr = emu.readArg(1);
    const state = emu.readArg(3);
    const dc = emu.getDC(hdc);
    if (!dc) return 0;
    const rect = readRect(rectPtr);
    if (!drawFrameControl(dc.ctx, rect, emu.readArg(2), state)) return 0;
    if (state & DFCS_ADJUSTRECT) {
      writeRect(rectPtr, { left: rect.left + EDGE_WIDTH, top: rect.top + EDGE_WIDTH, right: rect.right - EDGE_WIDTH, bottom: rect.bottom - EDGE_WIDTH });
    }
    emu.syncDCToCanvas(hdc);
    return 1;
  });

  user32.register('DrawFocusRect', 2, () => 1);
  user32.register('DrawIcon', 4, () => 1);

  // DrawIconEx(hdc, xLeft, yTop, hIcon, cxWidth, cyWidth, istepIfAniCur, hbrFlickerFreeDraw, diFlags)
  user32.register('DrawIconEx', 9, () => 1);
  user32.register('DrawAnimatedRects', 4, () => 1);

  user32.register('CreateCursor', 7, () => emu.handles.alloc('cursor', {}));

  // GetUpdateRect(hWnd, lpRect, bErase) → BOOL
  user32.register('GetUpdateRect', 3, () => {
    const _hwnd = emu.readArg(0);
    const rectPtr = emu.readArg(1);
    if (rectPtr) {
      emu.memory.writeU32(rectPtr, 0);
      emu.memory.writeU32(rectPtr + 4, 0);
      emu.memory.writeU32(rectPtr + 8, 0);
      emu.memory.writeU32(rectPtr + 12, 0);
    }
    return 0; // no update region
  });

  user32.register('RedrawWindow', 4, () => {
    const hwnd = emu.readArg(0);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (wnd) { wnd.needsPaint = true; wnd.needsErase = true; }
    return 1;
  });

  // ScrollWindowEx(hWnd, dx, dy, prcScroll, prcClip, hrgnUpdate, prcUpdate, flags) → int
  // Return SIMPLEREGION (1)
  user32.register('ScrollWindowEx', 8, () => 1);

  // InvalidateRgn(hWnd, hRgn, bErase) → BOOL
  user32.register('InvalidateRgn', 3, () => {
    const hwnd = emu.readArg(0);
    const _hrgnUpdate = emu.readArg(1);
    const bErase = emu.readArg(2);
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (wnd && !wnd.painting) {
      wnd.needsPaint = true;
      if (bErase) wnd.needsErase = true;
    }
    return 1;
  });
}
