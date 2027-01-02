import { activateMdiChildAt } from '../lib/emu/win32/user32/mdi-client';
import { followPointer } from '../lib/emu/win32/user32/caption-move';
import type { Emulator } from '../lib/emu/emulator';
import type { WindowInfo } from '../lib/emu/win32/user32/index';
import { CS_DBLCLKS, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_RBUTTONDBLCLK, WM_RBUTTONDOWN, WS_DISABLED } from '../lib/emu/win32/types';
import { cursorPosition } from '../lib/emu/win32/user32/cursor';
import { clientInset, clientOrigin, takesScreen } from '../lib/emu/win32/user32/_helpers';
import { secondaryWindows, topLevelOf } from '../lib/emu/win32/user32/top-level';

/** Milliseconds in which a program hears that the button was let go */
const CAPTURE_LEFT_OVER = 500;
let lastHeld = 0;

const MK_LBUTTON = 0x0001, MK_RBUTTON = 0x0002, MK_SHIFT = 0x0004, MK_CONTROL = 0x0008, MK_MBUTTON = 0x0010;

const VK_LBUTTON = 0x01, VK_RBUTTON = 0x02, VK_MBUTTON = 0x04;
const MOUSE_BUTTON_KEYS = [[MK_LBUTTON, VK_LBUTTON], [MK_RBUTTON, VK_RBUTTON], [MK_MBUTTON, VK_MBUTTON]];

export function mouseKeys(e: MouseEvent): number {
  let flags = 0;
  if (e.buttons & 1) flags |= MK_LBUTTON;
  if (e.buttons & 2) flags |= MK_RBUTTON;
  if (e.buttons & 4) flags |= MK_MBUTTON;
  if (e.shiftKey) flags |= MK_SHIFT;
  if (e.ctrlKey) flags |= MK_CONTROL;
  return flags;
}

const makeLParam = (x: number, y: number) => ((y & 0xFFFF) << 16) | (x & 0xFFFF);

function isDisabled(emu: Emulator, hwnd: number): boolean {
  return !!((emu.handles.get<WindowInfo>(hwnd)?.style ?? 0) & WS_DISABLED);
}

/** Position of a window's client area inside the client area of root */
function offsetInRoot(emu: Emulator, hwnd: number, root: number): { x: number; y: number } {
  let x = 0, y = 0;
  while (hwnd && hwnd !== root) {
    const w = emu.handles.get<WindowInfo>(hwnd);
    if (!w) break;
    const inset = clientInset(w);
    x += w.x + inset.x; y += w.y + inset.y;
    hwnd = w.parent;
  }
  return { x, y };
}

/** A place that was worked out from a pixel is that pixel again */
const ROUNDING = 1e-3;

/** The pixel of a canvas under the pointer; the canvas may be shown larger than it is */
export function pixelAt(canvas: HTMLCanvasElement, e: { clientX: number; clientY: number }): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect(), pixel = (position: number, size: number, pixels: number): number =>
    size === pixels ? Math.round(position) : Math.floor(position * pixels / size + ROUNDING);
  return { x: pixel(e.clientX - rect.left, rect.width, canvas.width), y: pixel(e.clientY - rect.top, rect.height, canvas.height) };
}

/** Where the program believes the pointer to be, in the client area of its main window */
export function pointerInMainWindow(emu: Emulator): { x: number; y: number } {
  const originOf = (hwnd: number) => clientOrigin(emu, hwnd ? emu.handles.get<WindowInfo>(hwnd) : null);
  const { x, y } = cursorPosition(emu, originOf), origin = originOf(emu.mainWindow);
  return { x: x - origin.x, y: y - origin.y };
}

const DOUBLE_CLICK_MS = 500, DOUBLE_CLICK_PIXELS = 2;
let lastPress: { button: number; time: number; x: number; y: number } | null = null;

/** Message of a pressed mouse button. Browsers do not count the clicks in pointerdown */
export function pressMessage(e: PointerEvent): number {
  const { button, timeStamp: time, clientX: x, clientY: y } = e, last = lastPress;
  const isSecond = !!last && last.button === button && time - last.time <= DOUBLE_CLICK_MS
    && Math.abs(x - last.x) <= DOUBLE_CLICK_PIXELS && Math.abs(y - last.y) <= DOUBLE_CLICK_PIXELS;
  lastPress = isSecond ? null : { button, time, x, y };
  if (button === 2) return isSecond ? WM_RBUTTONDBLCLK : WM_RBUTTONDOWN;
  return isSecond ? WM_LBUTTONDBLCLK : WM_LBUTTONDOWN;
}

/** Only windows whose class asks for them get double clicks, others a second press */
function forClass(emu: Emulator, hwnd: number, message: number): number {
  const ownClass = emu.handles.get<WindowInfo>(hwnd)?.classInfo;
  if (!ownClass || !isSubclassed(emu, ownClass) || ownClass.style & CS_DBLCLKS || ownClass.baseClassName) return message;
  return message === WM_LBUTTONDBLCLK ? WM_LBUTTONDOWN : message === WM_RBUTTONDBLCLK ? WM_RBUTTONDOWN : message;
}

/**
 * Post a mouse message for a pointer event on the surface of emu.mainWindow.
 * For a popup, emu is a view of the emulator whose mainWindow is that popup.
 */
export function postPointerMessage(emu: Emulator, canvas: HTMLCanvasElement, e: PointerEvent, msg: number): void {
  const root = emu.mainWindow;
  // A modal dialog or message box takes all input; so does a window's own modal loop
  if (!root || emu.messageBoxes.length > 0 || emu.dialogState || isDisabled(emu, root)) return;
  if (emu.audioContext?.state === 'suspended') emu.audioContext.resume();

  const scale = canvas.getBoundingClientRect().width / canvas.width || 1;
  emu.pagePointer = { x: e.clientX / scale, y: e.clientY / scale };
  if (emu.moving) { followPointer(emu, emu.pagePointer.x, emu.pagePointer.y, (e.buttons & 1) !== 0); return; }

  const { pointerHold } = emu, pixel = pixelAt(canvas, e);
  // A button that is reported later than it was released says nothing about where the pointer is now
  const late = pointerHold.held && e.movementX === undefined, moves = msg === WM_MOUSEMOVE && !late;
  const { x, y } = pointerHold.held && (late || document.pointerLockElement)
    ? pointerHold.movedBy(moves ? e.movementX : 0, moves ? e.movementY : 0) : pointerHold.moved(pixel.x, pixel.y);
  const wParam = mouseKeys(e);
  emu.restingMouse = undefined;
  emu.pointer = { hwnd: root, x, y };
  if (!late) emu.rawInput.moveTo(pixel.x, pixel.y);
  for (const [i, [button, vk]] of MOUSE_BUTTON_KEYS.entries()) {
    emu.rawInput.button(i, (wParam & button) !== 0);
    if (wParam & button) emu.keyStates.add(vk); else emu.keyStates.delete(vk);
  }
  if (emu.capturedWindow) {
    const captured = emu.capturedWindow;
    const o = offsetInRoot(emu, captured, root);
    const cx = x - o.x, cy = y - o.y;
    // Release a capture left over when no button has been down for a while and the pointer is outside
    if (wParam) lastHeld = performance.now();
    else if (msg === WM_MOUSEMOVE && performance.now() - lastHeld > CAPTURE_LEFT_OVER) {
      const cw = emu.handles.get<WindowInfo>(captured);
      if (cw && (cx < 0 || cy < 0 || cx >= cw.width || cy >= cw.height)) emu.capturedWindow = 0;
    }
    emu.postMessage(emu.capturedWindow, forClass(emu, emu.capturedWindow, msg), wParam, makeLParam(cx, cy));
  } else {
    const hit = emu.windowFromPoint(x, y);
    if (msg !== WM_MOUSEMOVE && !emu.isNE) activateMdiChildAt(emu, hit.hwnd);
    emu.postMessage(hit.hwnd, forClass(emu, hit.hwnd, msg), wParam, makeLParam(hit.x, hit.y));
  }
}

const WHEEL_DELTA = 120, PIXELS_PER_NOTCH = 100, LINES_PER_NOTCH = 3;
let turned = 0;

/** The wheel turns over a window: that window gets WM_MOUSEWHEEL. Lists and text fields of the page scroll by themselves */
export function postWheelMessage(emu: Emulator, surface: HTMLElement, canvas: HTMLCanvasElement, e: WheelEvent): void {
  const root = emu.mainWindow;
  if (emu.isNE || !root || emu.messageBoxes.length > 0 || emu.dialogState || isDisabled(emu, root) || e.ctrlKey) return;
  for (let at = e.target as HTMLElement | null; at && at !== surface; at = at.parentElement) {
    if (at.matches('input, select') || (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY))) return;
  }
  const notches = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? e.deltaY / PIXELS_PER_NOTCH
    : e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY / LINES_PER_NOTCH : e.deltaY;
  if (notches * turned < 0) turned = 0;
  turned += notches;
  const whole = Math.trunc(turned);
  if (!whole) return;
  turned -= whole;
  const { x, y } = pixelAt(canvas, e);
  const origin = clientOrigin(emu, emu.handles.get<WindowInfo>(root));
  const wParam = ((-whole * WHEEL_DELTA & 0xFFFF) << 16 | mouseKeys(e)) >>> 0;
  emu.postMessage(emu.windowFromPoint(x, y).hwnd, WM_MOUSEWHEEL, wParam, makeLParam(origin.x + x, origin.y + y));
}

/**
 * A program that has the whole screen sees the pointer stop at the edge, which is how games scroll.
 * Its screen may be a window here, or have black borders, so the pointer stays at the edge while it is outside.
 */
export function holdPointerAtEdge(emu: Emulator, canvas: HTMLCanvasElement, e: PointerEvent): void {
  const root = emu.mainWindow;
  const wnd = emu.handles.get<WindowInfo>(root);
  if (wnd && emu.pointerHold.held) { postPointerMessage(emu, canvas, e, WM_MOUSEMOVE); return; }
  if (!wnd || !takesScreen(emu, wnd)) return;
  const rect = canvas.getBoundingClientRect();
  const clamp = (position: number, size: number, pixels: number) =>
    Math.max(0, Math.min(pixels - 1, Math.floor(position * pixels / size)));
  const x = clamp(e.clientX - rect.left, rect.width, canvas.width);
  const y = clamp(e.clientY - rect.top, rect.height, canvas.height);
  emu.restingMouse = undefined;
  emu.pointer = { hwnd: root, x, y };
  emu.rawInput.moveTo(x, y);
  // The mouse goes on moving when the pointer cannot
  const beyond = (position: number, size: number): number => (position < 0 ? -size : position >= size ? size : 0);
  emu.rawInput.moveBeyond(beyond(e.clientX - rect.left, rect.width), beyond(e.clientY - rect.top, rect.height));
}

const ES_MULTILINE = 0x0004;
// Keys that mean nothing to a text field, but may to the program it belongs to
const FIELD_LEAVES = /^(Escape|F\d+)$/, LINE_LEAVES = /^(Enter|NumpadEnter|ArrowUp|ArrowDown|PageUp|PageDown)$/;

/** Keys that move in a text. The browser does that, whatever the program does with them */
const MOVES_IN_TEXT = /^(Arrow\w+|Home|End|Page\w+|Delete|Insert|Shift\w+|Control\w+|CapsLock|Num[A-Z]\w+)$/;

/** Together with Ctrl the browser does in a field what Windows does in an edit control; the others may be accelerators of the program */
const EDITS_TEXT = /^Key[ACVXYZ]$/;

/** Whether a program has put a procedure of its own in front of that of an edit control */
export const isSubclassed = (emu: Emulator, { wndProc }: { wndProc: number }): boolean =>
  !!wndProc && wndProc !== emu._builtinWndProcA && wndProc !== emu._builtinWndProcW;

/** Whether the browser does something with a key that the program hears about as well */
export const browserActsToo = (emu: Emulator, hwnd: number, code: string): boolean =>
  MOVES_IN_TEXT.test(code) && !!((emu.handles.get<WindowInfo>(hwnd)?.style ?? 0) & ES_MULTILINE || !LINE_LEAVES.test(code));

/** Handle of the edit control in which a key was pressed, when the program should get that key; otherwise 0 */
export function editLeavingKey(emu: Emulator, e: KeyboardEvent): number {
  const { target, code } = e, hwnd = target instanceof HTMLElement ? Number(target.dataset.hwnd ?? 0) : 0;
  const wnd = hwnd ? emu.handles.get<WindowInfo>(hwnd) : null;
  if (!wnd || emu.dialogState) return 0;
  if (FIELD_LEAVES.test(code) || (!(wnd.style & ES_MULTILINE) && LINE_LEAVES.test(code))) return hwnd;
  if (e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing && !EDITS_TEXT.test(code) && /^(Key|Digit|Control)/.test(code)) return hwnd;
  // A subclassed control may treat Tab and Enter in its own way
  if (!emu.isNE && isSubclassed(emu, wnd)) {
    const isShortcut = (e.ctrlKey || e.metaKey) && !e.getModifierState('AltGraph');
    return e.isComposing || e.key === 'Process' || isShortcut || e.metaKey ? 0 : hwnd;
  }
  return wnd.wndProc && /^(Tab|Enter|NumpadEnter)$/.test(code) ? hwnd : 0;
}

/** Window that receives keyboard input, or 0 when every candidate is disabled */
export function keyboardTarget(emu: Emulator): number {
  if (emu.isNE && emu.focusedWindow) return emu.focusedWindow;
  const active = activeWindow(emu);
  // Built-in controls take their input through the DOM, so keys that reach here
  // while one has the focus go to its top-level window.
  const focused = emu.handles.get<WindowInfo>(emu.focusedWindow);
  if (active && focused?.wndProc && topLevelOf(emu, emu.focusedWindow)?.hwnd === active) return emu.focusedWindow;
  return active;
}

function activeWindow(emu: Emulator): number {
  const popups = secondaryWindows(emu);
  if (!emu.isNE && popups.some(({ hwnd, style }) => hwnd === emu.activeWindow && !(style & WS_DISABLED))) return emu.activeWindow;
  // Modal: the main window is disabled and the topmost enabled popup is active
  if (!isDisabled(emu, emu.mainWindow)) return emu.mainWindow;
  for (let i = popups.length - 1; i >= 0; i--) {
    if (!(popups[i].style & WS_DISABLED)) return popups[i].hwnd;
  }
  return 0;
}
