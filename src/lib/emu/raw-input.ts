/** What the keyboard and mouse report, before it becomes window messages */
export type RawInputEvent =
  | { device: 'keyboard'; scanCode: number; down: boolean }
  | { device: 'mouse'; axis: number; delta: number; beyond?: boolean }
  | { device: 'mouse'; button: number; down: boolean };

const EXTENDED_KEY = 0x80;

export class RawInput {
  private readonly keys = new Set<number>();
  private readonly buttons = new Set<number>();
  /** Starts where GetCursorPos says the pointer is, as programs add the movement to that */
  private position = { x: 0, y: 0 };
  readonly listeners = new Set<(event: RawInputEvent) => void>();

  isKeyDown(scanCode: number): boolean { return this.keys.has(scanCode); }
  isButtonDown(button: number): boolean { return this.buttons.has(button); }
  keysDown(): Iterable<number> { return this.keys; }

  /** A key by its scan code; `extended` keys are those whose code follows 0xE0 */
  key(scanCode: number, extended: boolean, down: boolean): void {
    if (!scanCode) return;
    const code = extended ? scanCode | EXTENDED_KEY : scanCode;
    if (this.keys.has(code) === down) return;
    if (down) this.keys.add(code); else this.keys.delete(code);
    this.report({ device: 'keyboard', scanCode: code, down });
  }

  button(button: number, down: boolean): void {
    if (this.buttons.has(button) === down) return;
    if (down) this.buttons.add(button); else this.buttons.delete(button);
    this.report({ device: 'mouse', button, down });
  }

  /** The pointer moved to a place on the screen */
  moveTo(x: number, y: number): void {
    const from = this.position;
    this.position = { x, y };
    this.move(x - from.x, y - from.y);
  }

  /** The program put the pointer elsewhere, which is not a movement of the mouse */
  placeAt(x: number, y: number): void { this.position = { x, y }; }

  /** The mouse went on moving against an edge of the screen, where the pointer stays */
  moveBeyond(dx: number, dy: number): void { this.move(dx, dy, true); }

  /** A locked mouse moved on by just so much while the pointer stayed at an edge */
  moveFurther(dx: number, dy: number): void { this.move(dx, dy); }

  private move(dx: number, dy: number, beyond = false): void {
    if (dx) this.report({ device: 'mouse', axis: 0, delta: dx, beyond });
    if (dy) this.report({ device: 'mouse', axis: 1, delta: dy, beyond });
  }

  private report(event: RawInputEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
