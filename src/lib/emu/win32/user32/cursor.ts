import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import { ERROR_FILE_NOT_FOUND, HTCLIENT, WM_MOUSEMOVE, WS_CHILD } from '../types';
import { clientOrigin } from './_helpers';
import { cursorCss, loadIconImage, type IconInfo } from './icon';
import { secondaryWindows } from './top-level';

const ARROW_CSS = 'var(--win2k-cursor)';
const WM_MOUSELAST = 0x020D;

/** Cursors of the system, by IDC_ constant */
const SYSTEM_CURSORS: Record<number, string> = {
  32512: ARROW_CSS,     // IDC_ARROW
  32513: 'text',        // IDC_IBEAM
  32514: 'wait',        // IDC_WAIT
  32515: 'crosshair',   // IDC_CROSS
  32516: 'n-resize',    // IDC_UPARROW
  32642: 'nwse-resize', // IDC_SIZENWSE
  32643: 'nesw-resize', // IDC_SIZENESW
  32644: 'ew-resize',   // IDC_SIZEWE
  32645: 'ns-resize',   // IDC_SIZENS
  32646: 'move',        // IDC_SIZEALL
  32648: 'not-allowed', // IDC_NO
  32649: 'pointer',     // IDC_HAND
  32650: 'progress',    // IDC_APPSTARTING
  32651: 'help',        // IDC_HELP
};
const IDC_ARROW = 32512;

const loadedCursors = new WeakMap<Emulator, Map<string, number>>();

/** Handle of a cursor of a module, or of the system when `instance` is 0. The same cursor always has the same handle. */
export function loadCursor(emu: Emulator, instance: number, name: number | string): number {
  let loaded = loadedCursors.get(emu);
  if (!loaded) loadedCursors.set(emu, loaded = new Map());
  const key = `${instance}:${name}`;
  let handle = loaded.get(key);
  if (!handle || !emu.handles.get(handle)) {
    const image = instance ? loadIconImage(emu, instance, 'cursor', name) : null;
    const info: IconInfo = image ? { image } : { css: SYSTEM_CURSORS[instance ? IDC_ARROW : Number(name)] ?? ARROW_CSS };
    handle = emu.handles.alloc('cursor', info);
    loaded.set(key, handle);
  }
  return handle;
}

/** Show the current cursor, or none, over the windows */
function updateCursorShape(emu: Emulator): void {
  if (!emu.canvas) return;
  const cursor = emu.handles.get<IconInfo>(emu.currentCursor);
  if (cursor?.image) cursor.css ??= cursorCss(cursor.image);
  const css = emu.cursorDisplayCount < 0 || !emu.currentCursor ? 'none' : cursor?.css || ARROW_CSS;
  const surfaces = [emu.canvas, emu.canvas.parentElement, ...secondaryWindows(emu).map(w => w.domCanvas)];
  for (const surface of surfaces) if (surface?.style) surface.style.cursor = css;
}

/** Whether the window under the pointer chooses the cursor before it gets this message */
export function choosesCursor(emu: Emulator, message: number): boolean {
  return message >= WM_MOUSEMOVE && message <= WM_MOUSELAST && !emu.capturedWindow;
}

/** lParam of the WM_SETCURSOR that comes before a mouse message in the client area */
export const setCursorParam = (message: number): number => ((message << 16) | HTCLIENT) >>> 0;

/** What DefWindowProc does with WM_SETCURSOR once the parent has let it: show the cursor of the window's class */
export function setClassCursor(emu: Emulator, hwnd: number, lParam: number): number {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  // Built-in controls have the arrow
  const cursor = (lParam & 0xFFFF) === HTCLIENT && wnd?.wndProc ? wnd.classInfo?.hCursor : loadCursor(emu, 0, IDC_ARROW);
  if (!cursor) return 0;
  setCursor(emu, cursor);
  return 1;
}

/** The parent of a child window may choose the cursor first */
export function cursorParent(emu: Emulator, hwnd: number): WindowInfo | null {
  const wnd = emu.handles.get<WindowInfo>(hwnd);
  const parent = wnd && wnd.style & WS_CHILD ? emu.handles.get<WindowInfo>(wnd.parent) : null;
  return parent?.wndProc ? parent : null;
}

/** Returns the cursor there was before */
export function setCursor(emu: Emulator, hCursor: number): number {
  const previous = emu.currentCursor;
  emu.currentCursor = hCursor;
  updateCursorShape(emu);
  return previous;
}

/** Returns the new display count */
export function showCursor(emu: Emulator, show: boolean): number {
  emu.cursorDisplayCount += show ? 1 : -1;
  updateCursorShape(emu);
  return emu.cursorDisplayCount;
}

/** Mouse position on the screen, given where the client area of a window begins */
export function cursorPosition(emu: Emulator, originOf: (hwnd: number) => { x: number; y: number }): { x: number; y: number } {
  const resting = emu.restingMouse?.();
  if (resting) emu.pointer = { hwnd: emu.mainWindow, ...resting };
  const origin = originOf(emu.pointer.hwnd);
  const position = { x: origin.x + emu.pointer.x, y: origin.y + emu.pointer.y };
  const clip = emu.cursorClip;
  // A program that puts the pointer back wants to know all of the movement, however long its last picture took
  if (!clip || emu.pointerHold.held) return position;
  return {
    x: Math.max(clip.left, Math.min(clip.right - 1, position.x)),
    y: Math.max(clip.top, Math.min(clip.bottom - 1, position.y)),
  };
}

/** SetCursorPos, in coordinates of the screen */
export function movePointerTo(emu: Emulator, x: number, y: number, from: { x: number; y: number }): void {
  const real = emu.onMovePointer?.(x - from.x, y - from.y) ?? false;
  if (real) emu.rawInput.placeAt(x, y);
  const origin = clientOrigin(emu, emu.handles.get<WindowInfo>(emu.mainWindow));
  emu.pointerHold.put(x - origin.x, y - origin.y, real);
  emu.restingMouse = undefined;
  emu.pointer = { hwnd: 0, x, y };
}

export function registerCursor(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');
  const readName = (address: number, wide: boolean) => (wide ? emu.memory.readUTF16String(address) : emu.memory.readCString(address));

  const load = (wide: boolean) => () => {
    const name = emu.readArg(1);
    return loadCursor(emu, emu.readArg(0), name < 0x10000 ? name : readName(name, wide));
  };
  user32.register('LoadCursorA', 2, load(false));
  user32.register('LoadCursorW', 2, load(true));

  // Cursors from files keep the default shape
  const loadFile = (wide: boolean) => () => {
    if (emu.fs.findFile(emu.resolvePath(readName(emu.readArg(0), wide)), emu.additionalFiles)) return loadCursor(emu, 0, IDC_ARROW);
    emu.lastError = ERROR_FILE_NOT_FOUND;
    return 0;
  };
  user32.register('LoadCursorFromFileA', 1, loadFile(false));
  user32.register('LoadCursorFromFileW', 1, loadFile(true));
  const position = () => cursorPosition(emu, hwnd => clientOrigin(emu, hwnd ? emu.handles.get<WindowInfo>(hwnd) : null));

  user32.register('SetCursor', 1, () => setCursor(emu, emu.readArg(0)));
  user32.register('GetCursor', 0, () => emu.currentCursor);
  user32.register('ShowCursor', 1, () => showCursor(emu, emu.readArg(0) !== 0));

  user32.register('GetCursorPos', 1, () => {
    const address = emu.readArg(0);
    const { x, y } = position();
    emu.memory.writeU32(address, x >>> 0);
    emu.memory.writeU32(address + 4, y >>> 0);
    return 1;
  });
  user32.register('SetCursorPos', 2, () => {
    movePointerTo(emu, emu.readArg(0) | 0, emu.readArg(1) | 0, position());
    return 1;
  });
  // Windows keeps the position with each message; this is the current one
  user32.register('GetMessagePos', 0, () => {
    const { x, y } = position();
    return (((y & 0xFFFF) << 16) | (x & 0xFFFF)) >>> 0;
  });

  user32.register('ClipCursor', 1, () => {
    const address = emu.readArg(0);
    const read = (index: number) => emu.memory.readU32(address + index * 4) | 0;
    emu.cursorClip = address ? { left: read(0), top: read(1), right: read(2), bottom: read(3) } : null;
    return 1;
  });
  user32.register('GetClipCursor', 1, () => {
    const address = emu.readArg(0);
    const clip = emu.cursorClip ?? { left: 0, top: 0, right: emu.screenWidth, bottom: emu.screenHeight };
    [clip.left, clip.top, clip.right, clip.bottom].forEach((value, i) => emu.memory.writeU32(address + i * 4, value >>> 0));
    return 1;
  });
}
