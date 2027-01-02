import { programPainted, programPaints } from './control-colors';
import { startPaint } from './update-region';
import { brushFill } from '../gdi32/brush-fill';
import { scaled } from '../gdi32/scaling';
import { drawWithRop2, R2_NOT } from '../../gdi-rop2';
import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import { getFrameDC, releaseFrameDC } from '../../frame-dc';
import { getClientDC, releaseChildFrameDC } from '../gdi32/window-dc';
import { clientInset, clientOrigin, clientSize } from './_helpers';
import { setClip } from '../gdi32/dc-state';
import { combine, EVERYWHERE, inBoth, inFirstOnly, move } from '../gdi32/region-shape';
import type { RegionInfo } from '../gdi32/types';
import {
  WM_PAINT, WM_ERASEBKGND, SIZEOF_PAINTSTRUCT, SYS_COLORS,
} from '../types';
import { drawEdge, type Rect } from './draw-edge';
import { drawFrameControl } from './frame-control';

const BF_ADJUST = 0x2000, DFCS_ADJUSTRECT = 0x2000;
const EDGE_WIDTH = 2;
const DCX_WINDOW = 1, DCX_EXCLUDERGN = 0x40, DCX_INTERSECTRGN = 0x80, DCX_LOCKWINDOWUPDATE = 0x400;
const PATCOPY = 0x00F00021;
/** The numbers of the system colors plus one stand for brushes */
const SYSTEM_BRUSHES = 30;

export function registerPaint(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  // DC operations
  user32.register('GetDC', 1, () => {
    const hwnd = emu.readArg(0);
    return getClientDC(emu, hwnd);
  });

  user32.register('GetDCEx', 3, () => {
    const hwnd = emu.readArg(0), flags = emu.readArg(2), region = emu.handles.get<RegionInfo>(emu.readArg(1))?.shape;
    const hdc = flags & DCX_WINDOW ? getFrameDC(emu, hwnd) : getClientDC(emu, hwnd, !!(flags & DCX_LOCKWINDOWUPDATE)), dc = emu.getDC(hdc);
    if (dc && region && flags & (DCX_INTERSECTRGN | DCX_EXCLUDERGN)) { // on the screen
      const wnd = emu.handles.get<WindowInfo>(hwnd), origin = clientOrigin(emu, wnd), inset = wnd && flags & DCX_WINDOW ? clientInset(wnd) : { x: 0, y: 0 };
      setClip(dc, combine(dc.clip ?? EVERYWHERE, move(region, inset.x - origin.x, inset.y - origin.y), flags & DCX_INTERSECTRGN ? inBoth : inFirstOnly));
    }
    return hdc;
  });

  user32.register('GetWindowDC', 1, () => {
    const hwnd = emu.readArg(0);
    return getFrameDC(emu, hwnd);
  });

  user32.register('ReleaseDC', 2, () => {
    const hwnd = emu.readArg(0);
    const hdc = emu.readArg(1);
    if (releaseFrameDC(emu, hdc)) return 1;
    if (!releaseChildFrameDC(emu, hdc)) emu.releaseChildDC(hdc);
    return 1;
  });

  user32.register('BeginPaint', 2, () => {
    const at = emu.readArg(1), wnd = emu.handles.get<WindowInfo>(emu.readArg(0));
    if (wnd) programPaints(wnd);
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
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (wnd) programPainted(emu, wnd);
    return 1;
  });

  // FillRect (USER32, not GDI32)
  user32.register('FillRect', 3, scaled(emu, '.F.', () => {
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
    const color = hBrush > 0 && hBrush <= SYSTEM_BRUSHES ? SYS_COLORS[hBrush - 1] : undefined;
    const brush = color === undefined ? emu.getBrush(hBrush) : { color, isNull: false };
    if (brush && !brush.isNull) {
      dc.ctx.fillStyle = brushFill(dc, brush);
      dc.ctx.fillRect(left, top, right - left, bottom - top);
      emu.syncDCToCanvas(hdc);
    }
    return 1;
  }));

  user32.register('FrameRect', 3, () => { // (dc, rectangle, brush): a frame one logical unit wide
    const hdc = emu.readArg(0), { left, top, right, bottom } = readRect(emu.readArg(1)), given = emu.readArg(2);
    if (!emu.getDC(hdc)) return 0;
    if (right <= left || bottom <= top) return 0;
    const brush = given > 0 && given <= SYSTEM_BRUSHES ? emu.callApi('USER32.DLL:GetSysColorBrush', given - 1) : given;
    if (!emu.getBrush(brush)) return 0;
    const old = emu.callApi('GDI32.DLL:SelectObject', hdc, brush);
    for (const [x, y, width, height] of [[left, top, right - left, 1], [left, bottom - 1, right - left, 1], [left, top, 1, bottom - top], [right - 1, top, 1, bottom - top]]) {
      emu.callApi('GDI32.DLL:PatBlt', hdc, x, y, width, height, PATCOPY);
    }
    emu.callApi('GDI32.DLL:SelectObject', hdc, old);
    return 1;
  });

  user32.register('InvertRect', 2, scaled(emu, '.F', () => {
    const hdc = emu.readArg(0), dc = emu.getDC(hdc), rect = readRect(emu.readArg(1));
    if (!dc) return 0;
    const width = rect.right - rect.left, height = rect.bottom - rect.top;
    if (width > 0 && height > 0) {
      drawWithRop2(dc, R2_NOT, () => dc.ctx.fillRect(rect.left, rect.top, width, height), rect);
      emu.syncDCToCanvas(hdc);
    }
    return 1;
  }));

  const readRect = (address: number): Rect => ({
    left: emu.memory.readI32(address), top: emu.memory.readI32(address + 4),
    right: emu.memory.readI32(address + 8), bottom: emu.memory.readI32(address + 12),
  });
  const writeRect = (address: number, r: Rect): void =>
    [r.left, r.top, r.right, r.bottom].forEach((value, i) => emu.memory.writeU32(address + i * 4, value >>> 0));

  user32.register('DrawEdge', 4, scaled(emu, '.B..', () => {
    const hdc = emu.readArg(0);
    const rectPtr = emu.readArg(1);
    const flags = emu.readArg(3);
    const dc = emu.getDC(hdc);
    if (!dc) return 0;
    const inner = drawEdge(dc.ctx, readRect(rectPtr), emu.readArg(2), flags);
    if (flags & BF_ADJUST) writeRect(rectPtr, inner);
    emu.syncDCToCanvas(hdc);
    return 1;
  }));

  user32.register('DrawFrameControl', 4, scaled(emu, '.B..', () => {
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
  }));

  user32.register('DrawAnimatedRects', 4, () => 1);

  // GetUpdateRect(hWnd, lpRect, bErase) → BOOL
}
