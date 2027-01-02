import type { Emulator } from '../../emulator';
import { getChildFrameDC, releaseChildFrameDC } from '../gdi32/window-dc';
import { COLOR_WINDOWFRAME, WS_BORDER, WS_DLGFRAME, WS_EX_CLIENTEDGE, WS_EX_STATICEDGE, WS_THICKFRAME } from '../types';
import { hasPaintedFrame, standardInset } from './_helpers';
import { BDR_SUNKENOUTER, BF_RECT, drawEdge, EDGE_RAISED, EDGE_SUNKEN, sysColorCss } from './draw-edge';
import type { WindowInfo } from './types';

/** What DefWindowProc does with WM_NCPAINT: the edges that the styles of a child window ask for */
export function paintFrame(emu: Emulator, hwnd: number): void {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd?.visible || !hasPaintedFrame(wnd) || !standardInset(wnd).x) return;
  const hdc = getChildFrameDC(emu, hwnd), dc = emu.getDC(hdc);
  if (!dc) return;
  const { ctx } = dc, { style, exStyle } = wnd;
  let rect = { left: 0, top: 0, right: wnd.width, bottom: wnd.height };
  if (exStyle & WS_EX_STATICEDGE) rect = drawEdge(ctx, rect, BDR_SUNKENOUTER, BF_RECT);
  if (exStyle & WS_EX_CLIENTEDGE) rect = drawEdge(ctx, rect, EDGE_SUNKEN, BF_RECT);
  if (style & (WS_THICKFRAME | WS_DLGFRAME)) drawEdge(ctx, rect, EDGE_RAISED, BF_RECT);
  else if (style & WS_BORDER) {
    const width = rect.right - rect.left, height = rect.bottom - rect.top;
    ctx.fillStyle = sysColorCss(COLOR_WINDOWFRAME);
    for (const [x, y, w, h] of [[0, 0, width, 1], [0, height - 1, width, 1], [0, 0, 1, height], [width - 1, 0, 1, height]]) ctx.fillRect(rect.left + x, rect.top + y, w, h);
  }
  emu.screenDirty = true;
  releaseChildFrameDC(emu, hdc);
}
