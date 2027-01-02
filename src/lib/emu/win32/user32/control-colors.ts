import { windowContext } from '../../window-canvas';
import type { Emulator } from '../../emulator';
import {
  COLOR_BTNFACE, SYS_COLORS, WM_CTLCOLOREDIT, WM_CTLCOLORLISTBOX, WM_CTLCOLORSTATIC, WS_DISABLED,
} from '../types';
import { fetchNewTexts } from './list-view';
import { isPaintedArea, paintArea } from './plain-areas';
import type { WindowInfo } from './types';

/** Colors that the program chose for a control which the page shows */
export interface ControlColors { background?: string; text?: string }

const BS_TYPEMASK = 0x0F, BS_DEFPUSHBUTTON = 1, BS_PUSHBOX = 10, ES_READONLY = 0x0800;
const DWL_MSGRESULT = 0, TRUE = 1, BLACK = 0;

const classOf = (wnd: WindowInfo): string => (wnd.classInfo.baseClassName ?? wnd.classInfo.className).toUpperCase();
/** Push buttons cover their whole area with colors of their own, and the program paints owner-drawn ones */
const showsParentColor = (wnd: WindowInfo): boolean => {
  const type = wnd.style & BS_TYPEMASK;
  return classOf(wnd) === 'BUTTON' && type > BS_DEFPUSHBUTTON && type < BS_PUSHBOX;
};
const css = (color: number): string => `rgb(${color & 0xFF},${color >> 8 & 0xFF},${color >> 16 & 0xFF})`;

/** The message with which a control asks its parent for colors; 0 when it does not */
export function colorMessage(wnd: WindowInfo): number {
  switch (classOf(wnd)) {
    case 'STATIC': return WM_CTLCOLORSTATIC;
    case 'BUTTON': return showsParentColor(wnd) ? WM_CTLCOLORSTATIC : 0;
    case 'LISTBOX': return WM_CTLCOLORLISTBOX;
    case 'EDIT': return wnd.style & (WS_DISABLED | ES_READONLY) ? WM_CTLCOLORSTATIC : WM_CTLCOLOREDIT;
    case 'COMBOBOX': return wnd.style & WS_DISABLED ? WM_CTLCOLORSTATIC : WM_CTLCOLOREDIT;
    default: return 0;
  }
}

/** Ask the parent of a control for its colors, which `then` gets; `send` calls the procedure of the parent */
function ask<T>(emu: Emulator, wnd: WindowInfo, send: (wndProc: number, args: [number, number, number, number], after: (answer: number) => T) => T,
  then: (colors: ControlColors) => T): T {
  const message = emu.isNE ? 0 : colorMessage(wnd), parent = message ? emu.handles.get<WindowInfo>(wnd.parent) : null;
  if (!parent?.wndProc) return then({});
  const hdc = emu.getWindowDC(wnd.hwnd), before = emu.getDC(hdc);
  const kept = before && { textColor: before.textColor, bkColor: before.bkColor, bkMode: before.bkMode };
  if (before) before.textColor = BLACK;
  return send(parent.wndProc, [parent.hwnd, message, hdc, wnd.hwnd], answer => {
    const dc = emu.getDC(hdc), text = dc?.textColor ?? BLACK;
    if (dc && kept) Object.assign(dc, kept);
    // A dialog procedure answers TRUE and leaves the brush in the window
    const result = answer === TRUE && (parent.extraBytes?.length ?? 0) >= DWL_MSGRESULT + 4
      ? new DataView(Uint8Array.from(parent.extraBytes!).buffer).getUint32(DWL_MSGRESULT, true) : answer >>> 0;
    const brush = result ? emu.getBrush(result) : null, background = brush && !brush.isNull ? css(brush.color) : brush && classOf(wnd) === 'EDIT' ? 'transparent' : undefined; // a hollow brush leaves what is behind
    const usual = showsParentColor(wnd) && background === css(SYS_COLORS[COLOR_BTNFACE]);
    return then({ background: usual ? undefined : background, text: text === BLACK ? undefined : css(text) });
  });
}

/** The colors of a control right now, outside of its painting */
export function controlColors(emu: Emulator, wnd: WindowInfo): ControlColors {
  return ask<ControlColors>(emu, wnd, (wndProc, args, after) => after(emu.callWndProc(wndProc, ...args) ?? 0), colors => colors);
}

/**
 * The page shows the background of a control behind the canvas that the program draws on. A program may have filled
 * that before it lets the control paint itself: take it away there, and give its color to the picture instead.
 */
function takeBackground(emu: Emulator, wnd: WindowInfo): string | undefined {
  const ctx = showsParentColor(wnd) && wnd.domCanvas ? windowContext(emu, wnd.domCanvas) : null;
  if (!ctx?.canvas.width || !ctx.canvas.height) return undefined;
  const { width, height } = ctx.canvas, [red, green, blue, alpha] = ctx.getImageData(0, height - 1, 1, 1).data;
  if (!alpha) return undefined;
  ctx.save();
  ctx.resetTransform();
  ctx.clearRect(0, 0, width, height);
  ctx.restore();
  return `rgb(${red},${green},${blue})`;
}

function settle(emu: Emulator, wnd: WindowInfo, { background, text }: ControlColors): void {
  const filled = takeBackground(emu, wnd), colors = { background: background ?? filled, text };
  if (colors.background === wnd.colors?.background && colors.text === wnd.colors?.text) return;
  wnd.colors = colors;
  emu.notifyControlOverlays();
}

const isStatic = (wnd: WindowInfo): boolean => classOf(wnd) === 'STATIC';

function setSelfPainted(emu: Emulator, wnd: WindowInfo, selfPainted: boolean): void {
  if (!!wnd.selfPainted === selfPainted) return;
  wnd.selfPainted = selfPainted;
  emu.notifyControlOverlays();
}

/** The procedure that a program put in front of a static control begins or ends painting */
export function programPaints(wnd: WindowInfo): void { if (wnd.wndProc && isStatic(wnd)) wnd.ownPaint = true; }
export function programPainted(emu: Emulator, wnd: WindowInfo): void {
  if (wnd.ownPaint) setSelfPainted(emu, wnd, true); // without leaving anything to the control
  wnd.ownPaint = false;
}

/** A control paints itself, as the last step of a handler: only its colors are still unknown to the page */
export function paintControl(emu: Emulator, wnd: WindowInfo): number | undefined {
  if (isPaintedArea(emu, wnd)) { paintArea(emu, wnd); return 0; }
  if (isStatic(wnd)) {
    wnd.ownPaint = false;
    setSelfPainted(emu, wnd, false);
  }
  fetchNewTexts(emu, wnd);
  return ask<number | undefined>(emu, wnd, (wndProc, [hwnd, message, wParam, lParam], after) =>
    emu.tailCallWndProc(wndProc, hwnd, message, wParam, lParam, after), colors => { settle(emu, wnd, colors); return 0; });
}

/** The same for a control without a procedure of the program in front of it, while messages are looked for */
export function paintPlainControl(emu: Emulator, wnd: WindowInfo): void {
  if (isPaintedArea(emu, wnd)) return paintArea(emu, wnd);
  if (!emu.isNE) fetchNewTexts(emu, wnd);
  if (!emu.isNE && colorMessage(wnd)) settle(emu, wnd, controlColors(emu, wnd));
}
