import { windowContext } from './window-canvas';
import { intersect, isEmpty, subtract, type Box } from './rect-list';
import { isToolbar } from './win32/user32/toolbar';
import { isPaintedArea } from './win32/user32/plain-areas';
import { isPaintedStatusBar, isStatusBar, statusEdges, statusTexts } from './win32/user32/status-bar';
import { invalidate } from './update-area';
import { caretOverlay } from './win32/user32/caret';
import { LVS_TYPEMASK, LVSIL_NORMAL, LVSIL_SMALL } from './win32/list-view-constants';
import { controlColors } from './win32/user32/control-colors';
import type { Emulator, ControlOverlay } from './emulator';
import { pixelBaseline } from '../gdi';
import { moveBy, restoreState, saveState } from './window-surface';
import type { WindowInfo } from './win32/user32/index';
import type { BrushInfo } from './win32/gdi32/types';
import { SB_CTL, SB_HORZ, SB_VERT, SCROLL_BAR_SIZE, SCROLL_CORNER_CLASS, isPaintedListView, scrollBarView, windowBars } from './win32/user32/scroll-bars';
import { clientInset, clientSize, getClientSize, getNonClientMetrics } from './win32/user32/_helpers';
import { shapeClip } from './win32/user32/window-shape';
import { isTreeView } from './win32/user32/tree-view';
import { viewTree } from './win32/user32/tree-view-input';
import { secondaryWindows, isSecondaryWindow } from './win32/user32/top-level';
import {
  WM_ERASEBKGND, WM_CTLCOLORBTN, SYS_COLORS, COLOR_BTNFACE, COLOR_BTNTEXT,
  WS_CLIPCHILDREN, ODT_BUTTON, ODA_DRAWENTIRE, ODS_SELECTED, ODS_DISABLED, SS_TYPEMASK, WS_BORDER, WS_DLGFRAME, WS_THICKFRAME,
} from './win32/types';

/** Coverage from which a pixel belongs to a glyph that is drawn without smoothing */
const HALF_COVERED = 112;

const PIXEL_TEXT_CACHE = 500;
const pixelTexts = new Map<string, OffscreenCanvas>();

/** Text of a pixel font as it was drawn before, or drawn now: only whole pixels */
function pixelText(font: string, color: string, text: string, baseline: number): OffscreenCanvas {
  const key = `${font}|${color}|${text}`;
  let canvas = pixelTexts.get(key);
  if (canvas) {
    pixelTexts.delete(key); // to the end of the queue
  } else {
    const bold = font.includes('bold '), regular = font.replace('bold ', '');
    canvas = new OffscreenCanvas(1, 1);
    let glyphs = canvas.getContext('2d', { willReadFrequently: true })!;
    glyphs.font = regular;
    canvas.width = Math.ceil(glyphs.measureText(text).width) + 2 * PIXEL_TEXT_MARGIN;
    canvas.height = baseline * 2 + 2 * PIXEL_TEXT_MARGIN;
    glyphs = canvas.getContext('2d', { willReadFrequently: true })!;
    glyphs.font = regular;
    glyphs.fillStyle = color;
    // Windows makes a bitmap font bold by drawing it twice
    for (let i = 0; i <= Number(bold); i++) glyphs.fillText(text, PIXEL_TEXT_MARGIN + i, PIXEL_TEXT_MARGIN + baseline);
    sharpen(glyphs, canvas.width, canvas.height);
    if (pixelTexts.size >= PIXEL_TEXT_CACHE) pixelTexts.delete(pixelTexts.keys().next().value!);
  }
  pixelTexts.set(key, canvas);
  return canvas;
}
const PIXEL_TEXT_MARGIN = 4;

function drawPixelText(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, text: string, x: number, y: number, baseline: number,
): void {
  const above = ctx.textBaseline === 'top' ? 0 : ctx.textBaseline === 'middle' ? (baseline + 2) / 2 : baseline;
  ctx.drawImage(pixelText(ctx.font, String(ctx.fillStyle), text, baseline),
    Math.round(x) - PIXEL_TEXT_MARGIN, Math.round(y - above) - PIXEL_TEXT_MARGIN);
}

function sharpen(ctx: OffscreenCanvasRenderingContext2D, width: number, height: number): void {
  const image = ctx.getImageData(0, 0, width, height);
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = image.data[i] >= HALF_COVERED ? 255 : 0;
  ctx.putImageData(image, 0, 0);
}

/** Draw text the way the browser does, or without smoothed edges */
export function fillTextBitmap(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  text: string, x: number, y: number, smooth = true,
): void {
  if (!text) return;
  const baseline = pixelBaseline(ctx.font);
  if (baseline !== null) { drawPixelText(ctx, text, x, y, baseline); return; }
  if (smooth) { ctx.fillText(text, x, y); return; }
  const { actualBoundingBoxLeft: left, actualBoundingBoxRight: right, actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent } = ctx.measureText(text);
  const originX = Math.ceil(left) + 1, originY = Math.ceil(ascent) + 1;
  const width = originX + Math.ceil(right) + 1, height = originY + Math.ceil(descent) + 1;
  if (width <= 2 || height <= 2) return;
  const glyphs = new OffscreenCanvas(width, height).getContext('2d')!;
  glyphs.font = ctx.font;
  glyphs.textBaseline = ctx.textBaseline;
  glyphs.fillStyle = ctx.fillStyle;
  glyphs.fillText(text, originX, originY);
  sharpen(glyphs, width, height);
  ctx.drawImage(glyphs.canvas, x - originX, y - originY);
}

/** Lightweight overlay-only update: sends control overlay data to Preact without triggering WM_PAINT */
export function notifyControlOverlays(emu: Emulator): void {
  notifyPopups(emu);
  const wnd = emu.handles.get<WindowInfo>(emu.mainWindow);
  if (!wnd || !emu.onControlsChanged) return;
  const allChildren: CollectedChild[] = [];
  collectChildren(emu, wnd, 0, 0, allChildren);
  const overlays = buildOverlays(emu, allChildren, wnd);
  emu.onControlsChanged(overlays);
}

/** Send the secondary windows and their controls to the UI */
function notifyPopups(emu: Emulator): void {
  if (!emu.onPopupsChanged) return;
  emu.onPopupsChanged(secondaryWindows(emu).map(wnd => {
    const { cw, ch } = getClientSize(wnd.style, !!wnd.hMenu, wnd.width, wnd.height, emu.isNE, wnd.shaped);
    const children: CollectedChild[] = [];
    collectChildren(emu, wnd, 0, 0, children);
    return {
      hwnd: wnd.hwnd, title: wnd.title, x: wnd.x, y: wnd.y,
      clientW: cw, clientH: ch, style: wnd.style, borderless: !!wnd.shaped, seeThrough: !wnd.childList?.length && (wnd.shaped || !(wnd.style & (WS_BORDER | WS_DLGFRAME | WS_THICKFRAME))), clip: shapeClip(wnd),
      controls: buildOverlays(emu, children, wnd),
    };
  }));
}

const DOM_CLASSES = ['BUTTON', 'EDIT', 'STATIC', 'LISTBOX', 'COMBOBOX', 'SCROLLBAR', 'MSCTLS_TRACKBAR32', 'MSCTLS_PROGRESS32', 'SYSANIMATE32', 'MSCTLS_HOTKEY32', 'RICHEDIT20W', 'RICHEDIT20A', 'RICHEDIT', 'SYSTABCONTROL32', 'SYSLISTVIEW32', 'MSCTLS_STATUSBAR32', 'MSCTLS_STATUSBAR', 'SYSTREEVIEW32'];

/** The standard scroll bars of a window whose client area starts at (x, y) */
function standardBars(emu: Emulator, wnd: WindowInfo, x: number, y: number): ControlOverlay[] {
  const { vertical, horizontal } = windowBars(wnd);
  if (emu.isNE || (!vertical && !horizontal)) return [];
  const { cw, ch } = clientSize(wnd);
  const make = (bar: number, place: { x: number; y: number; width: number; height: number }): ControlOverlay => ({
    controlId: 0, childHwnd: wnd.hwnd, className: 'SCROLLBAR', ...place, style: 0, exStyle: 0, title: '', checked: 0, fontHeight: 0,
    trackPos: 0, trackMin: 0, trackMax: 0, scroll: scrollBarView(wnd, bar),
  });
  const corner = { ...make(SB_VERT, { x: x + cw, y: y + ch, width: SCROLL_BAR_SIZE, height: SCROLL_BAR_SIZE }), className: SCROLL_CORNER_CLASS, scroll: undefined };
  return [
    ...(vertical && horizontal ? [corner] : []),
    ...(vertical ? [make(SB_VERT, { x: x + cw, y, width: SCROLL_BAR_SIZE, height: ch })] : []),
    ...(horizontal ? [make(SB_HORZ, { x, y: y + ch, width: cw, height: SCROLL_BAR_SIZE })] : []),
  ];
}

/** The parts of an MDI child that its client window and the children in front of it leave, relative to its corner */
function visibleInClient(emu: Emulator, child: WindowInfo, client: WindowInfo): Box[] {
  const { cw, ch } = clientSize(client), outer = (wnd: WindowInfo): Box => [wnd.x, wnd.y, wnd.x + wnd.width, wnd.y + wnd.height];
  let boxes = [intersect(outer(child), [0, 0, cw, ch])].filter(box => !isEmpty(box));
  for (const hwnd of client.childList ?? []) { // from the top down
    if (hwnd === child.hwnd) break;
    const other = emu.handles.get<WindowInfo>(hwnd);
    if (other?.visible) boxes = subtract(boxes, outer(other));
  }
  return boxes.map(([l, t, r, b]): Box => [l - child.x, t - child.y, r - child.x, b - child.y]);
}

function buildOverlays(emu: Emulator, allChildren: CollectedChild[], root: WindowInfo): ControlOverlay[] {
  const caret = caretOverlay(emu, root, 0, 0);
  const overlays: ControlOverlay[] = [...standardBars(emu, root, 0, 0), ...(caret ? [caret] : [])];
  const mdiChildMap = new Map<number, ControlOverlay>();
  let caretAt: { hwnd?: number; caret: ControlOverlay | null } | null = null as { hwnd?: number; caret: ControlOverlay | null } | null;

  /** Put a control into an MDI child, relative to the client area of that */
  const nest = (overlay: ControlOverlay, parent: ControlOverlay) => {
    const { bw, captionH } = getNonClientMetrics(parent.style, false, emu.isNE);
    overlay.x -= parent.x + bw;
    overlay.y -= parent.y + bw + captionH;
    parent.mdiChildren!.push(overlay);
  };

  for (const { hwnd: childHwnd, info: child, ox, oy, isMdiChild, mdiParentHwnd, covers } of allChildren) {
    const controlId = child.controlId ?? 0;
    const cn = child.classInfo.className.toUpperCase();
    if (emu.caret?.hwnd === childHwnd) {
      const { bw, captionH } = isMdiChild ? getNonClientMetrics(child.style, !!child.hMenu, emu.isNE) : { bw: 0, captionH: 0 }, inset = isMdiChild || emu.isNE ? { x: bw, y: bw + captionH } : clientInset(child);
      caretAt = { hwnd: isMdiChild ? childHwnd : mdiParentHwnd, caret: caretOverlay(emu, child, child.x + ox + inset.x, child.y + oy + inset.y) };
    }
    if (cn === '#32770') continue;
    if (!emu.isNE) {
      const inset = clientInset(child);
      const bars = standardBars(emu, child, child.x + ox + inset.x, child.y + oy + inset.y);
      const parent = mdiChildMap.get(mdiParentHwnd ?? 0);
      if (parent) bars.forEach(bar => nest(bar, parent)); else overlays.push(...bars);
      if ((isStatusBar(child) && isPaintedStatusBar(child)) || isPaintedListView(child) || isToolbar(child)) continue;
    }
    if (isPaintedArea(emu, child)) continue;
    // MDI children bypass the custom-wndProc filter (they need a DOM overlay for title bar/frame)
    if (!isMdiChild) {
      if (child.wndProc && !DOM_CLASSES.includes(cn) && !child.classInfo.baseClassName) continue;
    }
    const overlay: ControlOverlay = {
      controlId, childHwnd,
      className: cn,
      baseClassName: child.classInfo.baseClassName,
      x: child.x + ox, y: child.y + oy, width: child.width, height: child.height,
      style: child.style, exStyle: child.exStyle, title: child.title,
      checked: child.checked ?? 0,
      fontHeight: child.hFont ? (emu.handles.get<{ height: number }>(child.hFont)?.height ?? 0) : 0,
      trackPos: child.trackPos ?? 0,
      trackMin: child.trackMin ?? 0,
      trackMax: child.trackMax ?? 100,
    };
    if (covers.length) {
      const [x, y] = [child.x + ox, child.y + oy], whole: Box[] = [[0, 0, child.width, child.height]];
      const left = covers.reduce((boxes, [l, t, r, b]) => subtract(boxes, [l - x, t - y, r - x, b - y]), whole);
      if (!left.length) continue;
      overlay.uncovered = left;
    }
    const isDrawn = child.selfPainted && (child.classInfo.baseClassName ?? cn).toUpperCase() === 'STATIC';
    if (isDrawn) { overlay.title = ''; overlay.style &= ~SS_TYPEMASK; } // the picture of the window shows it
    const colors = isDrawn ? undefined : cn === 'STATIC' ? controlColors(emu, child) : child.colors;
    if (colors?.background) overlay.bgColor = colors.background;
    if (colors?.text) overlay.textColor = colors.text;
    if (isTreeView(child)) overlay.tree = viewTree(emu, child);
    if (child.lbItems) overlay.lbItems = child.lbItems;
    if (child.lbSelectedIndex !== undefined) overlay.lbSelectedIndex = child.lbSelectedIndex;
    if (child.lbSelectedIndices) overlay.lbSelectedIndices = Array.from(child.lbSelectedIndices);
    if (child.cbItems) overlay.cbItems = child.cbItems;
    if (child.cbSelectedIndex !== undefined) overlay.cbSelectedIndex = child.cbSelectedIndex;
    if (child.listColumns) overlay.listColumns = child.listColumns;
    if (child.listItems) overlay.listItems = child.listItems;
    const listImages = child.listImages?.[child.style & LVS_TYPEMASK ? LVSIL_SMALL : LVSIL_NORMAL];
    if (listImages) overlay.listImageUrls = emu.handles.get<{ images: (string | undefined)[] }>(listImages)?.images;
    if (isStatusBar(child)) Object.assign(overlay, { statusTexts: statusTexts(child), statusParts: statusEdges(child) });
    else if (child.statusTexts) Object.assign(overlay, { statusTexts: child.statusTexts, statusParts: child.statusParts });
    if (child.selfPainted) overlay.selfPainted = true;
    if (child.animation) overlay.animation = child.animation;
    if (cn === 'SCROLLBAR' && !emu.isNE) overlay.scroll = scrollBarView(child, SB_CTL);
    if (child.tabItems) overlay.tabItems = child.tabItems;
    if (child.tabSelectedIndex !== undefined) overlay.tabSelectedIndex = child.tabSelectedIndex;

    if (isMdiChild) {
      overlay.isMdiChild = true;
      overlay.mdiChildren = [];
      // Check if this MDI child is the active one
      const mdiClient = emu.handles.get<WindowInfo>(child.parent);
      if (mdiClient && mdiClient.mdiActiveChild === childHwnd) {
        overlay.isMdiActive = true;
      }
      if (child.maximized) overlay.isMdiMaximized = true;
      if (child.minimized) overlay.isMdiMinimized = true;
      // Pass MDICLIENT clip rect so MDI children don't overlap toolbar/statusbar
      // ox/oy already include mdiClient.x/y (set at collectChildren line 166)
      if (mdiClient) {
        overlay.mdiClientRect = { x: ox, y: oy, w: mdiClient.width, h: mdiClient.height };
        if (!emu.isNE) overlay.mdiVisible = visibleInClient(emu, child, mdiClient);
      }
      mdiChildMap.set(childHwnd, overlay);
      overlays.push(overlay);
    } else if (mdiParentHwnd) {
      // Nest inside MDI parent with position relative to the client area
      const parentOverlay = mdiChildMap.get(mdiParentHwnd);
      if (parentOverlay) {
        nest(overlay, parentOverlay);
      } else {
        overlays.push(overlay);
      }
    } else {
      overlays.push(overlay);
    }
  }
  if (caretAt?.caret) {
    const parent = mdiChildMap.get(caretAt.hwnd ?? 0);
    if (parent) nest(caretAt.caret, parent); else overlays.push(caretAt.caret);
  }
  return overlays;
}

interface CollectedChild {
  hwnd: number;
  info: WindowInfo;
  ox: number;
  oy: number;
  isMdiChild?: boolean;
  mdiParentHwnd?: number;
  /** Dialogs in front of it, in the coordinates of the root window */
  covers: Box[];
}

/** The dialogs among the children of a window that lie in front of one of them */
function dialogsAbove(emu: Emulator, parent: WindowInfo, hwnd: number, x: number, y: number): Box[] {
  const list = parent.childList ?? [], at = list.indexOf(hwnd);
  return (emu.isNE ? list.slice(at + 1) : list.slice(0, at)).flatMap((other): Box[] => {
    const wnd = emu.handles.get<WindowInfo>(other);
    if (!wnd?.visible || wnd.classInfo?.className !== '#32770') return [];
    return [[x + wnd.x, y + wnd.y, x + wnd.x + wnd.width, y + wnd.y + wnd.height]];
  });
}

/** Recursively collect all visible children from a window and its child dialogs */
function collectChildren(emu: Emulator, wnd: WindowInfo, offsetX: number, offsetY: number, out: CollectedChild[], mdiParentHwnd?: number, covers: Box[] = []): void {
  if (!wnd.childList) return;
  // In the order of creation, so that controls on the page do not change places
  for (const childHwnd of emu.isNE ? wnd.childList : [...wnd.childList].sort((a, b) => a - b)) {
    const child = emu.handles.get<WindowInfo>(childHwnd);
    if (!child) continue;
    // MDICLIENT: always recurse into it (structural container for MDI children)
    const cn = child.classInfo?.className?.toUpperCase();
    if (cn === 'MDICLIENT') {
      if (child.childList && child.childList.length > 0) {
        // MDICLIENT's direct children are MDI child windows
        for (const mdiChildHwnd of emu.isNE ? child.childList : [...child.childList].reverse()) { // from the bottom up
          const mdiChild = emu.handles.get<WindowInfo>(mdiChildHwnd);
          if (!mdiChild) continue;
          // Include minimized MDI children (they render as small title bars)
          if (!mdiChild.visible && !mdiChild.minimized) continue;
          out.push({ hwnd: mdiChildHwnd, info: mdiChild, ox: offsetX + child.x, oy: offsetY + child.y, isMdiChild: true, covers });
          // Recurse into MDI child's children (skip if minimized — no client area visible)
          if (!mdiChild.minimized && mdiChild.childList && mdiChild.childList.length > 0) {
            const { bw, captionH } = getNonClientMetrics(mdiChild.style, !!mdiChild.hMenu, emu.isNE);
            collectChildren(emu, mdiChild,
              offsetX + child.x + mdiChild.x + bw,
              offsetY + child.y + mdiChild.y + bw + captionH,
              out, mdiChildHwnd);
          }
        }
      }
      continue;
    }
    if (!child.visible || child.comboPart) continue;
    const above = [...covers, ...dialogsAbove(emu, wnd, childHwnd, offsetX, offsetY)];
    out.push({ hwnd: childHwnd, info: child, ox: offsetX, oy: offsetY, mdiParentHwnd, covers: above });
    // Recurse into child's children (e.g. tab pages, toolbar controls)
    if (child.childList && child.childList.length > 0) {
      let childOffY = offsetY + child.y;
      // CCS toolbar: the x86 COMMCTRL computes an internal height larger than
      // the displayed height (e.g. 49px vs 27px). Child windows (like combobox)
      // are positioned by MoveWindow using the internal height, while canvas-
      // painted buttons use the DC ccsYOffset. Overlay children need a partial
      // offset to align with DC-shifted button painting.
      const internalH = child.internalHeight;
      if (internalH && internalH > child.height) {
        childOffY += Math.round((internalH - child.height) / 5);
      }
      const inset = clientInset(child);
      collectChildren(emu, child, offsetX + child.x + inset.x, childOffY + inset.y, out, mdiParentHwnd, above);
    }
  }
}

export function renderChildControls(emu: Emulator, hwnd: number): void {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  if (!wnd) return;
  const popup = isSecondaryWindow(emu, hwnd, wnd);
  if (popup) notifyPopups(emu);
  if (!wnd.childList || (hwnd !== emu.mainWindow && !popup)) return;
  // A popup without a surface yet is repainted once the UI has created one
  const ctx = popup ? wnd.domCanvas && windowContext(emu, wnd.domCanvas) : emu.canvasCtx;
  if (!ctx) return;

  const allChildren: CollectedChild[] = [];
  collectChildren(emu, wnd, 0, 0, allChildren);

  if (false) { // DIAG: enable for debugging render cycles
  }

  // Notify overlays synchronously BEFORE custom draw so Preact renders
  // CompanionCanvas elements and sets wnd.domCanvas via ref callbacks.
  // This ensures sendDrawItem can draw directly to the companion canvas.
  if (emu.onControlsChanged && !popup) {
    const overlays = buildOverlays(emu, allChildren, wnd);
    if (overlays.length > 0) {
      emu.onControlsChanged(overlays);
    }
  }

  for (const { hwnd: childHwnd, info: child } of allChildren) {
    const className = child.classInfo.className.toUpperCase();
    const baseClass = (child.classInfo.baseClassName ?? className).toUpperCase();
    // Only canvas-render BS_OWNERDRAW buttons; all others rendered as DOM
    if (isOwnerDrawButton(child)) {
      if (child.domCanvas) {
        const cctx = windowContext(emu, child.domCanvas);
        if (cctx) cctx.clearRect(0, 0, child.width, child.height);
      }
      drawOwnerButton(emu, child);
      continue;
    }
    // Custom-class child controls with their own wndProc: send WM_PAINT
    if (child.wndProc && !['BUTTON', 'EDIT', 'STATIC', 'LISTBOX', 'COMBOBOX', 'SCROLLBAR', 'RICHEDIT20W', 'RICHEDIT20A', 'RICHEDIT'].includes(className)) {
      // The parent's painting left these alone
      if (!emu.isNE && wnd.style & WS_CLIPCHILDREN) continue;
      invalidate(child, null, !emu.isNE);
      if (child.wndProc === emu._builtinWndProcA) continue; // painted in its turn
      if (emu.isNE) {
        emu.callWndProc16(child.wndProc, childHwnd, 0x000F, 0, 0); // WM_PAINT (Win16 PASCAL)
      } else {
        // The parent's painting covered the child, so its background is stale too
        if (!DOM_CLASSES.includes(baseClass)) {
          const hdc = emu.getWindowDC(childHwnd);
          emu.callWndProc(child.wndProc, childHwnd, WM_ERASEBKGND, hdc, 0);
          emu.releaseChildDC(hdc);
        }
        child.needsErase = false;
        emu.callWndProc(child.wndProc, childHwnd, 0x000F, 0, 0); // WM_PAINT (Win32 stdcall)
      }
      child.needsPaint = false;
    }
  }
}

const BS_TYPEMASK = 0x0F, BS_OWNERDRAW = 0x0B;

export function isOwnerDrawButton(wnd: WindowInfo): boolean {
  // A superclassed control (e.g. a framework's own button class) still behaves as its base
  const { baseClassName, className } = wnd.classInfo;
  return (baseClassName ?? className).toUpperCase() === 'BUTTON' && (wnd.style & BS_TYPEMASK) === BS_OWNERDRAW;
}

/** Have the parent of an owner-drawn button paint it */
export function drawOwnerButton(emu: Emulator, button: WindowInfo): void {
  const parent = emu.handles.get<WindowInfo>(button.parent);
  if (parent?.wndProc) sendDrawItem(emu, parent.hwnd, parent, button, button.hwnd, button.controlId ?? 0);
}

function sendDrawItem(emu: Emulator, parentHwnd: number, parentWnd: WindowInfo, child: WindowInfo, childHwnd: number, controlId: number): void {
  if (!emu.drawItemStructAddr) {
    emu.drawItemStructAddr = emu.allocHeap(48);
  }
  const addr = emu.drawItemStructAddr;

  // If the child has a companion canvas, draw directly to it (no translate needed).
  // Otherwise fall back to parent's DC with translate.
  const useDomCanvas = !!child.domCanvas;
  const hdc = useDomCanvas ? emu.getWindowDC(childHwnd) : emu.getWindowDC(parentHwnd);

  const dc = emu.getDC(hdc);
  if (dc && !useDomCanvas) {
    // Apply translate so drawing at (0,0) maps to (child.x, child.y) on canvas
    saveState(dc);
    moveBy(dc, child.x, child.y);
  }

  // Windows prepares the DC via WM_CTLCOLORBTN before WM_DRAWITEM:
  // the default (DefWindowProc) sets bk=COLOR_BTNFACE, text=COLOR_BTNTEXT,
  // then the parent may override with its own SetBkColor/SetTextColor.
  if (dc) {
    if (!emu.isNE && child.hFont) emu.callApi('GDI32.DLL:SelectObject', hdc, child.hFont);
    dc.bkColor = SYS_COLORS[COLOR_BTNFACE];
    dc.textColor = SYS_COLORS[COLOR_BTNTEXT];
    if (!emu.isNE && parentWnd.wndProc) {
      emu.callWndProc(parentWnd.wndProc, parentHwnd, WM_CTLCOLORBTN, hdc, childHwnd);
    }
  }

  let itemState = 0;
  if (child.style & 0x08000000) itemState |= ODS_DISABLED; // WS_DISABLED
  if (child._odsSelected) itemState |= ODS_SELECTED;       // pressed state

  emu.memory.writeU32(addr + 0,  ODT_BUTTON);  // CtlType
  emu.memory.writeU32(addr + 4,  controlId);   // CtlID
  emu.memory.writeU32(addr + 8,  0);           // itemID
  emu.memory.writeU32(addr + 12, ODA_DRAWENTIRE); // itemAction
  emu.memory.writeU32(addr + 16, itemState);   // itemState
  emu.memory.writeU32(addr + 20, childHwnd);   // hwndItem
  emu.memory.writeU32(addr + 24, hdc);         // hDC
  emu.memory.writeU32(addr + 28, 0);           // rcItem.left
  emu.memory.writeU32(addr + 32, 0);           // rcItem.top
  emu.memory.writeU32(addr + 36, child.width); // rcItem.right
  emu.memory.writeU32(addr + 40, child.height);// rcItem.bottom
  emu.memory.writeU32(addr + 44, 0);           // itemData

  if (emu.isNE) {
    // Win16 DRAWITEMSTRUCT uses 16-bit fields; build a 16-bit version
    // Layout: CtlType(2) CtlID(2) itemID(2) itemAction(2) itemState(2) hwndItem(2) hDC(2) rcItem(8=4x2) itemData(4)
    const addr16 = emu.drawItemStructAddr;
    emu.memory.writeU16(addr16 + 0,  ODT_BUTTON);  // CtlType
    emu.memory.writeU16(addr16 + 2,  controlId);   // CtlID
    emu.memory.writeU16(addr16 + 4,  0);           // itemID
    emu.memory.writeU16(addr16 + 6,  ODA_DRAWENTIRE); // itemAction
    emu.memory.writeU16(addr16 + 8,  itemState);   // itemState
    emu.memory.writeU16(addr16 + 10, childHwnd);   // hwndItem
    emu.memory.writeU16(addr16 + 12, hdc);         // hDC
    emu.memory.writeU16(addr16 + 14, 0);           // rcItem.left
    emu.memory.writeU16(addr16 + 16, 0);           // rcItem.top
    emu.memory.writeU16(addr16 + 18, child.width); // rcItem.right
    emu.memory.writeU16(addr16 + 20, child.height);// rcItem.bottom
    emu.memory.writeU32(addr16 + 22, 0);           // itemData
    emu.callWndProc16(parentWnd.wndProc, parentHwnd, 0x002B, controlId, addr16);
  } else {
    emu.callWndProc(parentWnd.wndProc, parentHwnd, 0x002B, controlId, addr);
  }

  // Restore DC transform
  if (dc && !useDomCanvas) {
    restoreState(dc);
  }
}
