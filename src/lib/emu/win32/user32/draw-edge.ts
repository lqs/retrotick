import type { DCInfo } from '../gdi32/types';
import {
  SYS_COLORS, COLOR_BTNHIGHLIGHT, COLOR_3DLIGHT, COLOR_BTNFACE, COLOR_BTNSHADOW, COLOR_3DDKSHADOW,
} from '../types';

export interface Rect { left: number; top: number; right: number; bottom: number }

export const BDR_RAISEDOUTER = 0x0001, BDR_SUNKENOUTER = 0x0002, BDR_RAISEDINNER = 0x0004, BDR_SUNKENINNER = 0x0008;
const BDR_OUTER = BDR_RAISEDOUTER | BDR_SUNKENOUTER, BDR_INNER = BDR_RAISEDINNER | BDR_SUNKENINNER;
export const EDGE_RAISED = BDR_RAISEDOUTER | BDR_RAISEDINNER;
export const EDGE_SUNKEN = BDR_SUNKENOUTER | BDR_SUNKENINNER;

const BF_LEFT = 0x0001, BF_TOP = 0x0002, BF_RIGHT = 0x0004, BF_BOTTOM = 0x0008;
export const BF_RECT = BF_LEFT | BF_TOP | BF_RIGHT | BF_BOTTOM;
export const BF_MIDDLE = 0x0800, BF_SOFT = 0x1000, BF_FLAT = 0x4000;

export function sysColorCss(index: number): string {
  const c = SYS_COLORS[index] ?? 0;
  return `rgb(${c & 0xFF},${(c >> 8) & 0xFF},${(c >> 16) & 0xFF})`;
}

/** Draw a 3D border and return the rectangle inside of it */
export function drawEdge(ctx: DCInfo['ctx'], rect: Rect, edge: number, flags: number): Rect {
  const r = { ...rect };
  const ring = (topLeft: number, bottomRight: number): void => {
    const w = r.right - r.left, h = r.bottom - r.top;
    ctx.fillStyle = sysColorCss(flags & BF_FLAT ? COLOR_BTNSHADOW : topLeft);
    if (flags & BF_TOP) ctx.fillRect(r.left, r.top, w, 1);
    if (flags & BF_LEFT) ctx.fillRect(r.left, r.top, 1, h);
    ctx.fillStyle = sysColorCss(flags & BF_FLAT ? COLOR_BTNSHADOW : bottomRight);
    if (flags & BF_BOTTOM) ctx.fillRect(r.left, r.bottom - 1, w, 1);
    if (flags & BF_RIGHT) ctx.fillRect(r.right - 1, r.top, 1, h);
    if (flags & BF_TOP) r.top++;
    if (flags & BF_LEFT) r.left++;
    if (flags & BF_BOTTOM) r.bottom--;
    if (flags & BF_RIGHT) r.right--;
  };
  const soft = (flags & BF_SOFT) !== 0;
  if (edge & BDR_RAISEDOUTER) ring(soft ? COLOR_BTNHIGHLIGHT : COLOR_3DLIGHT, COLOR_3DDKSHADOW);
  else if (edge & BDR_OUTER) ring(soft ? COLOR_3DDKSHADOW : COLOR_BTNSHADOW, COLOR_BTNHIGHLIGHT);
  if (edge & BDR_RAISEDINNER) ring(soft ? COLOR_3DLIGHT : COLOR_BTNHIGHLIGHT, COLOR_BTNSHADOW);
  else if (edge & BDR_INNER) ring(soft ? COLOR_BTNSHADOW : COLOR_3DDKSHADOW, COLOR_3DLIGHT);
  if (flags & BF_MIDDLE) {
    ctx.fillStyle = sysColorCss(COLOR_BTNFACE);
    ctx.fillRect(r.left, r.top, r.right - r.left, r.bottom - r.top);
  }
  return r;
}
