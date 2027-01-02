/** Where the pointer may go, in the coordinates of the page; it may reach beyond the screen */
export interface PointerArea { left: number; top: number; right: number; bottom: number; scale: number }

const EVENTS = ['pointermove', 'pointerdown', 'pointerup', 'mousemove', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'wheel'] as const;
/** A program that keeps putting the pointer back only wants to know how far the mouse went */
const PUT_BACK_MS = 250;
const FOCUSABLE = 'input, select, textarea, button, [tabindex]';
const CURSOR_IMAGE = /^url\("((?:[^"\\]|\\.)*)"\)\s*([\d.]+)?\s*([\d.]+)?/;

/** Further apart, the lock and the key that ended it do not belong together */
const ESCAPE_MS = 100;

const using = new Set<HTMLElement>();
const seen = { screenX: 0, screenY: 0, clientX: 0, clientY: 0, known: false };
const see = (e: MouseEvent): void => {
  // A locked mouse stays where it was
  if (e.isTrusted && !document.pointerLockElement) Object.assign(seen, { screenX: e.screenX, screenY: e.screenY, clientX: e.clientX, clientY: e.clientY, known: true });
};
for (const type of ['pointermove', 'pointerdown', 'pointerup'] as const) window.addEventListener(type, see, { capture: true, passive: true });

/** Where the mouse was last seen on the page */
export const mouseOnPage = (): { clientX: number; clientY: number } | null => (seen.known ? seen : null);

/** Where the mouse is on a page that fills the screen: the page has moved below it since its last event */
const mouseOnScreen = (): { x: number; y: number } => seen.known
  ? { x: seen.screenX - window.screenX, y: seen.screenY - window.screenY }
  : { x: window.innerWidth / 2, y: window.innerHeight / 2 };

/**
 * Keeps the mouse inside `root`, so that it cannot reach the bars that the browser and the system show at the edges of
 * the screen. A locked mouse only reports movement: the pointer is moved and drawn here, and what the mouse does is
 * sent to the element below that pointer. `onBeyond` hears of movement against an edge. `move` is for programs that put
 * the pointer elsewhere, and false while the mouse is not locked. `areaChanged` keeps it on the same pixel of the program.
 *
 * `held` is for a program in a window that only wants to know how far the mouse goes: it says where the program believes
 * the pointer to be. The mouse is locked by a click on the program then. The browser keeps the Esc that ends the lock to
 * itself, so the program gets one from here.
 */
export function lockPointer(root: HTMLElement, area: () => PointerArea, onBeyond: (dx: number, dy: number) => void, held?: () => { x: number; y: number }): { move: (dx: number, dy: number) => boolean; areaChanged: (from: PointerArea) => void; end: () => void } {
  let { x, y } = mouseOnScreen(), frame = 0, wasLocked = false, escaped = -Infinity, shown = '', putBack = -Infinity;
  const picture = document.createElement('img');
  Object.assign(picture.style, { position: 'absolute', left: '0', top: '0', maxWidth: 'none', pointerEvents: 'none', transformOrigin: '0 0', zIndex: '2147483647', display: 'none' });
  const isPutBack = (): boolean => performance.now() - putBack < PUT_BACK_MS;
  const isLocked = (): boolean => document.pointerLockElement === root;

  const lock = async (): Promise<void> => {
    if (isLocked() || (held ? !document.hasFocus() : document.fullscreenElement !== root)) return;
    try { await root.requestPointerLock?.(); } catch { /* at the next click */ }
  };

  const below = (): Element => {
    const inside = (position: number, size: number): number => Math.max(0, Math.min(size - 1, position));
    const element = document.elementFromPoint(inside(x, window.innerWidth), inside(y, window.innerHeight));
    return element && root.contains(element) ? element : root;
  };

  // Inside the last pixel
  const goTo = (toX: number, toY: number): void => {
    const { left, top, right, bottom, scale } = area();
    x = Math.max(left, Math.min(right - scale / 2, toX));
    y = Math.max(top, Math.min(bottom - scale / 2, toY));
  };

  const moveBy = (dx: number, dy: number): void => {
    const { scale } = area(), toX = x + dx, toY = y + dy;
    // The program puts it back before the next picture: an edge would only cut off a fast movement
    if (isPutBack()) { x = toX; y = toY; return; }
    goTo(toX, toY);
    const beyondX = Math.trunc((toX - x) / scale), beyondY = Math.trunc((toY - y) / scale);
    if (beyondX || beyondY) onBeyond(beyondX, beyondY);
  };

  const onKey = (e: KeyboardEvent): void => { if (e.isTrusted && e.code === 'Escape') escaped = performance.now(); };
  // A key that is pressed allows the lock as well as a click, and is often the first thing a player does
  const onPress = (e: KeyboardEvent): void => { if (held && e.isTrusted && e.code !== 'Escape' && !e.repeat) void lock(); };
  const pressEscape = (): void => {
    if (performance.now() - escaped < 2 * ESCAPE_MS) return; // this browser does pass it on
    const press = (type: string): boolean => window.dispatchEvent(new KeyboardEvent(type, { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true }));
    press('keydown');
    setTimeout(() => press('keyup'), ESCAPE_MS);
  };

  // The program hears where the pointer is before the mouse moves, as from Windows when a window appears below it
  const onLock = (): void => {
    if (!isLocked()) {
      if (wasLocked && held && document.hasFocus()) setTimeout(pressEscape, ESCAPE_MS);
      wasLocked = false;
      return;
    }
    wasLocked = true;
    if (held) ({ x, y } = held());
    goTo(x, y);
    below().dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, pointerType: 'mouse', isPrimary: true }));
  };

  const onProgram = (e: MouseEvent): boolean => {
    const { left, top, right, bottom } = area();
    return root.contains(e.target as Node) && e.clientX >= left && e.clientX < right && e.clientY >= top && e.clientY < bottom;
  };

  const redirect = (e: Event): void => {
    if (!e.isTrusted || !(e instanceof MouseEvent)) return;
    if (!isLocked()) {
      x = e.clientX;
      y = e.clientY;
      if (e.type === 'pointerdown' && (!held || onProgram(e))) void lock();
      return;
    }
    e.stopImmediatePropagation();
    e.preventDefault();
    if (e.type === 'pointermove') {
      // As far as on a screen of the size the program sees
      const speed = isPutBack() ? area().scale : 1;
      moveBy(e.movementX * speed, e.movementY * speed);
    }
    const init: PointerEventInit & WheelEventInit = {
      bubbles: true, cancelable: true, composed: true, view: window, detail: e.detail, button: e.button, buttons: e.buttons,
      clientX: x, clientY: y, screenX: x, screenY: y, movementX: e.movementX, movementY: e.movementY,
      shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey,
    };
    const target = below();
    if (e instanceof WheelEvent) {
      target.dispatchEvent(new WheelEvent(e.type, { ...init, deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode }));
    } else if (e instanceof PointerEvent) {
      target.dispatchEvent(new PointerEvent(e.type, { ...init, pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: e.isPrimary }));
    } else if (target.dispatchEvent(new MouseEvent(e.type, init)) && e.type === 'mousedown') {
      target.closest<HTMLElement>(FOCUSABLE)?.focus();
    }
  };

  // Programs change the cursor at any time, also while the mouse rests
  const draw = (): void => {
    frame = requestAnimationFrame(draw);
    const cursor = isLocked() ? getComputedStyle(below()).cursor : 'none';
    if (cursor !== shown) {
      shown = cursor;
      // Shapes that only the system can draw become the arrow
      const image = CURSOR_IMAGE.exec(cursor) ?? CURSOR_IMAGE.exec(getComputedStyle(document.documentElement).cursor);
      picture.style.display = cursor === 'none' || !image ? 'none' : 'block';
      if (image) {
        picture.src = image[1].replace(/\\(.)/g, '$1');
        picture.dataset.hotspot = `${-(image[2] ?? 0)}px, ${-(image[3] ?? 0)}px`;
      }
    }
    if (picture.style.display !== 'none') picture.style.transform = `translate(${x}px, ${y}px) scale(${area().scale}) translate(${picture.dataset.hotspot})`;
  };

  using.add(root);
  for (const type of EVENTS) window.addEventListener(type, redirect, { capture: true, passive: false });
  document.addEventListener('pointerlockchange', onLock);
  window.addEventListener('keydown', onKey, { capture: true });
  window.addEventListener('keydown', onPress);
  root.append(picture);
  draw();
  if (isLocked()) onLock(); else void lock();
  const move = (dx: number, dy: number): boolean => {
    if (!isLocked()) return false;
    // The part of a pixel that the pointer has gone stays, or slow movements would be lost
    x += dx;
    y += dy;
    putBack = performance.now();
    return true;
  };
  const areaChanged = (from: PointerArea): void => {
    if (!isLocked()) return;
    const to = area();
    goTo(to.left + (x - from.left) * to.scale / from.scale, to.top + (y - from.top) * to.scale / from.scale);
  };
  const end = (): void => {
    document.removeEventListener('pointerlockchange', onLock);
    window.removeEventListener('keydown', onKey, { capture: true });
    window.removeEventListener('keydown', onPress);
    using.delete(root);
    for (const type of EVENTS) window.removeEventListener(type, redirect, { capture: true });
    cancelAnimationFrame(frame);
    picture.remove();
    // Going to the full screen or back, the next one takes the lock over
    setTimeout(() => { if (isLocked() && !using.has(root)) document.exitPointerLock(); });
  };
  return { move, areaChanged, end };
}
