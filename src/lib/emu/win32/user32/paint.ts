import { startPaint } from './update-region';
import { brushFill } from '../gdi32/brush-fill';
import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import { getFrameDC, releaseFrameDC } from '../../frame-dc';
import { clientSize } from './_helpers';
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
    return getFrameDC(emu, hwnd);
  });

  user32.register('ReleaseDC', 2, () => {
    const hwnd = emu.readArg(0);
    const hdc = emu.readArg(1);
    if (releaseFrameDC(emu, hdc)) return 1;
    emu.releaseChildDC(hdc);
    return 1;
  });

  user32.register('BeginPaint', 2, () => {
    const at = emu.readArg(1);
    return startPaint(emu, emu.readArg(0), (hdc, box, stillToErase) => {
      emu.memory.fill(at, SIZEOF_PAINTSTRUCT, 0);
      // hdc, fErase, rcPaint
      [hdc, stillToErase ? 1 : 0, ...box].forEach((value, i) => emu.memory.writeU32(at + i * 4, value));
      return hdc;
    });
  });

  user32.register('EndPaint', 2, () => {
    const hwnd = emu.readArg(0);
    const _psPtr = emu.readArg(1);
    emu.endPaint(hwnd, 0);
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
    const color = hBrush > 0 && hBrush <= 30 ? SYS_COLORS[hBrush - 1] : undefined;
    const brush = color === undefined ? emu.getBrush(hBrush) : { color, isNull: false };
    if (brush && !brush.isNull) {
      dc.ctx.fillStyle = brushFill(dc, brush);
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
  user32.register('DrawAnimatedRects', 4, () => 1);

  // GetUpdateRect(hWnd, lpRect, bErase) → BOOL
}
