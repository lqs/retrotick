import type { Emulator } from './emulator';
import { intersect, isEmpty, subtract, type Box } from './rect-list';
import type { DCInfo } from './win32/gdi32/types';
import { shownHeight, clientInset } from './win32/user32/_helpers';
import { SCROLL_BAR_SIZE, windowBars } from './win32/user32/scroll-bars';
import type { WindowInfo } from './win32/user32/types';
import { WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS } from './win32/types';

type Context = DCInfo['ctx'];

/** Adds shapes to the path of a canvas */
type Trace = (ctx: Context) => void;

/** One change to the state of a canvas, to be made again when the DC gets its canvas back */
type Step =
  | { kind: 'save' }
  | { kind: 'move'; x: number; y: number }
  | { kind: 'clip'; trace: Trace; rule: CanvasFillRule };

/** Where a window shows on the canvas it shares with other windows */
export interface Placement { canvas: DCInfo['canvas']; ctx: Context; x: number; y: number; visible: Box[] | null }

/** `substitute`: drawing goes to another canvas for a while */
interface Shared { placement: Placement; steps: Step[]; substitute?: Context }
interface Holder { dc: DCInfo; width: number; height: number }

/**
 * Windows draw on the canvas of their top-level window, and a program may hold DCs of several
 * windows at once. A canvas has one state only, so it is handed from DC to DC: each one
 * remembers its origin, clipping and saved states.
 */
const shared = new WeakMap<DCInfo, Shared>();
const holders = new WeakMap<Context, Holder>();

function clip(ctx: Context, trace: Trace, rule: CanvasFillRule): void {
  ctx.beginPath();
  trace(ctx);
  ctx.clip(rule);
}

function enter(ctx: Context, state: Shared): void {
  const { x, y, visible } = state.placement;
  ctx.save();
  ctx.translate(x, y);
  if (visible) {
    ctx.beginPath();
    for (const [left, top, right, bottom] of visible) ctx.rect(left - x, top - y, right - left, bottom - top);
    ctx.clip();
  }
  for (const step of state.steps) {
    if (step.kind === 'save') ctx.save();
    else if (step.kind === 'move') ctx.translate(step.x, step.y);
    else clip(ctx, step.trace, step.rule);
  }
}

/** Pictures that go onto a canvas at the end of the frame, or before anything else is drawn there */
const waiting = new WeakMap<Context, Map<object, () => void>>();

/** Draw a whole picture later: of several from one source within a frame only the last is seen, and copying each would take long */
export function drawLater(ctx: Context, source: object, draw: () => void): void {
  if (typeof requestAnimationFrame !== 'function') { resetSurface(ctx); draw(); return; }
  let pictures = waiting.get(ctx);
  if (!pictures) {
    resetSurface(ctx);
    waiting.set(ctx, pictures = new Map());
    requestAnimationFrame(() => drawWaiting(ctx));
  }
  pictures.set(source, draw);
}

function drawWaiting(ctx: Context): void {
  const pictures = waiting.get(ctx);
  if (!pictures) return;
  waiting.delete(ctx);
  for (const draw of pictures.values()) draw();
}

/** Whether a DC has its canvas in common with others: that of a window or of the screen, not of a bitmap */
export const isOnSurface = (dc: DCInfo): boolean => shared.has(dc);

/** The canvas that a DC draws on, without taking it from the DC that has it */
export function canvasOf(dc: DCInfo): Context {
  const state = shared.get(dc);
  return state ? state.substitute ?? state.placement.ctx : dc.ctx;
}

/** Take a canvas back from the DC that has it, so that drawing starts at its corner and is not clipped */
export function resetSurface(ctx: Context | null | undefined): void {
  if (!ctx) return;
  drawWaiting(ctx);
  const holder = holders.get(ctx);
  if (!holder) return;
  holders.delete(ctx);
  // A canvas that got a new size has lost its state by itself
  if (ctx.canvas.width !== holder.width || ctx.canvas.height !== holder.height) return;
  const saves = shared.get(holder.dc)!.steps.filter(step => step.kind === 'save').length;
  for (let i = 0; i <= saves; i++) ctx.restore();
}

function hand(ctx: Context, dc: DCInfo): void {
  const holder = holders.get(ctx), { width, height } = ctx.canvas;
  if (holder?.dc === dc && holder.width === width && holder.height === height) return;
  resetSurface(ctx);
  enter(ctx, shared.get(dc)!);
  holders.set(ctx, { dc, width, height });
}

const samePlace = (a: Placement, b: Placement): boolean =>
  a.ctx === b.ctx && a.x === b.x && a.y === b.y && a.visible?.length === b.visible?.length
  && (a.visible ?? []).every((box, i) => box.every((edge, side) => edge === b.visible![i][side]));

/** Put a DC on a shared canvas, or move it there with its window */
export function placeDC(dc: DCInfo, placement: Placement): void {
  const state = shared.get(dc);
  if (state && samePlace(state.placement, placement)) return;
  if (state && holders.get(state.placement.ctx)?.dc === dc) resetSurface(state.placement.ctx);
  if (state) state.placement = placement;
  else {
    shared.set(dc, { placement, steps: [] });
    Object.defineProperty(dc, 'ctx', { configurable: true, enumerable: true, get: () => {
      const { substitute, placement: { ctx } } = shared.get(dc)!;
      if (substitute) return substitute;
      hand(ctx, dc);
      return ctx;
    }, set: (ctx: Context) => {
      const current = shared.get(dc)!;
      current.substitute = ctx === current.placement.ctx ? undefined : ctx;
    } });
  }
  dc.canvas = placement.canvas;
}

/** Give a canvas up when the DC is released */
export function leaveSurface(dc: DCInfo): void {
  const state = shared.get(dc);
  if (state && holders.get(state.placement.ctx)?.dc === dc) resetSurface(state.placement.ctx);
}

// The state of a DC's canvas has to be changed with these to outlast the current API call

export function saveState(dc: DCInfo): void {
  dc.ctx.save();
  shared.get(dc)?.steps.push({ kind: 'save' });
}

export function restoreState(dc: DCInfo): void {
  const steps = shared.get(dc)?.steps;
  if (steps) {
    let last = steps.length - 1;
    while (last >= 0 && steps[last].kind !== 'save') last--;
    if (last < 0) return;
    dc.ctx.restore();
    steps.length = last;
  } else dc.ctx.restore();
}

export function moveBy(dc: DCInfo, x: number, y: number): void {
  if (!x && !y) return;
  dc.ctx.translate(x, y);
  const steps = shared.get(dc)?.steps, last = steps?.[steps.length - 1];
  if (last?.kind === 'move') { last.x += x; last.y += y; }
  else steps?.push({ kind: 'move', x, y });
}

export function clipTo(dc: DCInfo, trace: Trace, rule: CanvasFillRule = 'nonzero'): void {
  clip(dc.ctx, trace, rule);
  shared.get(dc)?.steps.push({ kind: 'clip', trace, rule });
}

/** The part of a window that shows, without its edges or with them, in the coordinates of `root`'s client area */
export function visiblePart(emu: Emulator, wnd: WindowInfo, root: WindowInfo, size: { width: number; height: number }, withFrame = false): { x: number; y: number; visible: Box[] } {
  const chain: WindowInfo[] = [];
  for (let cur: WindowInfo | null | undefined = wnd; cur && cur !== root; cur = cur.parent ? emu.handles.get<WindowInfo>(cur.parent) : null) chain.unshift(cur);
  const bars = windowBars(root);
  let x = 0, y = 0, parent = root;
  let visible: Box[] = [[0, 0, size.width - (bars.vertical ? SCROLL_BAR_SIZE : 0), size.height - (bars.horizontal ? SCROLL_BAR_SIZE : 0)]];
  const outer = (at: WindowInfo): Box => [x + at.x, y + at.y, x + at.x + at.width, y + at.y + shownHeight(at)];
  for (const cur of chain) {
    const inset = withFrame && cur === wnd ? { x: 0, y: 0, right: 0, bottom: 0 } : clientInset(cur), [left, top, right, bottom] = outer(cur);
    visible = cur.visible ? visible.map(box => intersect(box, [left + inset.x, top + inset.y, right - inset.right, bottom - inset.bottom])).filter(box => !isEmpty(box)) : [];
    if (cur.style & WS_CLIPSIBLINGS) {
      const children = parent.childList ?? [];
      for (const hwnd of cur.win16 ? [...children].reverse() : children) { // from the top down
        if (hwnd === cur.hwnd || !visible.length) break;
        const sibling = emu.handles.get<WindowInfo>(hwnd);
        if (sibling?.visible) visible = subtract(visible, outer(sibling));
      }
    }
    x = left + inset.x;
    y = top + inset.y + Math.round(Math.max(0, (cur.internalHeight ?? 0) - cur.height) / 2);
    parent = cur;
  }
  if (wnd.style & WS_CLIPCHILDREN && !withFrame) {
    for (const hwnd of wnd.childList ?? []) {
      const child = emu.handles.get<WindowInfo>(hwnd);
      if (child?.visible && child.style & WS_CHILD) visible = subtract(visible, outer(child));
    }
  }
  return { x, y, visible };
}

/** The boxes of its window that a DC draws on, in the window's coordinates; null when it is not limited */
export function shownBoxes(dc: DCInfo): Box[] | null {
  const place = shared.get(dc)?.placement;
  return place?.visible?.map(([left, top, right, bottom]) => [left - place.x, top - place.y, right - place.x, bottom - place.y]) ?? null;
}
