const PUTS = 8, MIN_MS = 150;  // programs also put the pointer on a button, or back after a single step
const GAP_MS = 250;
const RELEASE_MS = 1000;       // a program may be busy for a moment

/**
 * Notices a program that keeps putting the pointer back to one place, and so only wants to know how far the mouse went.
 * A page cannot move the pointer, so what such a program hears is counted from that place on.
 */
export class PointerHold {
  /** Tells when a program starts and stops holding the pointer */
  onChange?: (held: boolean) => void;
  held = false;
  /** From where the mouse is in the client area of the main window to where the program is told it is */
  private offset = { x: 0, y: 0 };
  private mouse = { x: 0, y: 0 };
  /** Where the program believes the pointer to be, in the client area of the main window */
  told = { x: 0, y: 0 };
  /** The part of a pixel that is not told yet */
  private rest = { x: 0, y: 0 };
  private jumps = false;
  private place = { x: NaN, y: NaN };
  private puts = 0;
  private since = 0;
  private last = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** The mouse moved there; returns where that is for the program */
  moved(x: number, y: number): { x: number; y: number } {
    this.mouse = { x, y };
    if (this.held && this.jumps) this.offset = { x: this.told.x - x, y: this.told.y - y };
    this.jumps = false;
    return this.told = this.held ? { x: x + this.offset.x, y: y + this.offset.y } : { x, y };
  }

  /** A locked mouse went on by just so much: no place on the page is involved, which would have to be rounded */
  movedBy(dx: number, dy: number): { x: number; y: number } {
    const step = (axis: 'x' | 'y', by: number): number => {
      const exact = this.told[axis] + this.rest[axis] + by, whole = Math.round(exact);
      this.rest[axis] = exact - whole;
      return whole;
    };
    return this.told = { x: step('x', dx), y: step('y', dy) };
  }

  /** The pointer of the page will be elsewhere at its next event, without a movement of the mouse */
  willJump(): void { this.jumps = true; }

  /** The program put the pointer at a place of the client area. `real` says that the pointer of the page went there too */
  put(x: number, y: number, real: boolean): void {
    const now = performance.now();
    if (x !== this.place.x || y !== this.place.y || now - this.last > (this.held ? RELEASE_MS : GAP_MS)) {
      this.place = { x, y };
      this.puts = 0;
      this.since = now;
    }
    this.last = now;
    this.puts++;
    this.told = { x, y };
    this.offset = real ? { x: 0, y: 0 } : { x: x - this.mouse.x, y: y - this.mouse.y };
    if (!this.held && this.puts >= PUTS && now - this.since >= MIN_MS) this.change(true);
  }

  private change(held: boolean): void {
    this.held = held;
    this.onChange?.(held);
    if (held) this.watch(RELEASE_MS);
  }

  private watch(ms: number): void {
    this.timer = setTimeout(() => {
      const left = this.last + RELEASE_MS - performance.now();
      if (left > 0) this.watch(left); else this.change(false);
    }, ms);
  }

  /** The program has ended */
  end(): void {
    if (this.timer) clearTimeout(this.timer);
    this.held = false;
    this.onChange = undefined;
  }
}
