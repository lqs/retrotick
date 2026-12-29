import type { RawInput } from '../lib/emu/raw-input';

// Browser e.code → AT keyboard hardware scancode (make code)
export const CODE_TO_SCANCODE: Record<string, number> = {
  Escape: 0x01,
  Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06,
  Digit6: 0x07, Digit7: 0x08, Digit8: 0x09, Digit9: 0x0A, Digit0: 0x0B,
  Minus: 0x0C, Equal: 0x0D, Backspace: 0x0E, Tab: 0x0F,
  KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14,
  KeyY: 0x15, KeyU: 0x16, KeyI: 0x17, KeyO: 0x18, KeyP: 0x19,
  BracketLeft: 0x1A, BracketRight: 0x1B, Enter: 0x1C,
  KeyA: 0x1E, KeyS: 0x1F, KeyD: 0x20, KeyF: 0x21, KeyG: 0x22,
  KeyH: 0x23, KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26,
  Semicolon: 0x27, Quote: 0x28, Backquote: 0x29,
  Backslash: 0x2B,
  KeyZ: 0x2C, KeyX: 0x2D, KeyC: 0x2E, KeyV: 0x2F, KeyB: 0x30,
  KeyN: 0x31, KeyM: 0x32, Comma: 0x33, Period: 0x34, Slash: 0x35,
  NumpadDivide: 0x35, NumpadMultiply: 0x37, Space: 0x39, CapsLock: 0x3A,
  F1: 0x3B, F2: 0x3C, F3: 0x3D, F4: 0x3E, F5: 0x3F,
  F6: 0x40, F7: 0x41, F8: 0x42, F9: 0x43, F10: 0x44,
  NumLock: 0x45, ScrollLock: 0x46,
  Numpad7: 0x47, Numpad8: 0x48, Numpad9: 0x49, NumpadSubtract: 0x4A,
  Numpad4: 0x4B, Numpad5: 0x4C, Numpad6: 0x4D, NumpadAdd: 0x4E,
  Numpad1: 0x4F, Numpad2: 0x50, Numpad3: 0x51,
  Numpad0: 0x52, NumpadDecimal: 0x53,
  F11: 0x57, F12: 0x58,
  NumpadEnter: 0x1C,
  // Navigation keys (same scancodes as numpad equivalents)
  Home: 0x47, ArrowUp: 0x48, PageUp: 0x49,
  ArrowLeft: 0x4B, ArrowRight: 0x4D,
  End: 0x4F, ArrowDown: 0x50, PageDown: 0x51,
  Insert: 0x52, Delete: 0x53,
};

/** Keys whose code is preceded by 0xE0, except for modifiers */
export const EXTENDED_NAV_CODES = new Set([
  'Home', 'ArrowUp', 'PageUp',
  'ArrowLeft', 'ArrowRight',
  'End', 'ArrowDown', 'PageDown',
  'Insert', 'Delete',
  'NumpadDivide', 'NumpadEnter',
]);

export function getModifierScan(code: string): number | undefined {
  if (code === 'ShiftLeft') return 0x2A;
  if (code === 'ShiftRight') return 0x36;
  if (code === 'ControlLeft' || code === 'ControlRight') return 0x1D;
  if (code === 'AltLeft' || code === 'AltRight') return 0x38;
  return undefined;
}

const LPARAM_EXTENDED = 1 << 24, LPARAM_ALT = 1 << 29, LPARAM_WAS_DOWN = 1 << 30, LPARAM_RELEASED = 1 << 31;

const isExtended = (code: string): boolean => EXTENDED_NAV_CODES.has(code) || code === 'ControlRight' || code === 'AltRight';
const scanCodeOf = (code: string): number => CODE_TO_SCANCODE[code] ?? getModifierScan(code) ?? 0;

export function reportKey(input: RawInput, e: KeyboardEvent): void {
  input.key(scanCodeOf(e.code), isExtended(e.code), e.type === 'keydown');
}

/** lParam of the keyboard message for an event */
export function keyLParam(e: KeyboardEvent): number {
  const scan = scanCodeOf(e.code);
  const released = e.type === 'keyup';
  const extended = isExtended(e.code);
  return (1 | (scan << 16) | (extended ? LPARAM_EXTENDED : 0) | (e.altKey ? LPARAM_ALT : 0)
    | (released || e.repeat ? LPARAM_WAS_DOWN : 0) | (released ? LPARAM_RELEASED : 0)) >>> 0;
}

const CONTROL_CHARS: Record<string, number> = { Backspace: 0x08, Tab: 0x09, Enter: 0x0D, Escape: 0x1B };

/** Character that a key press stands for */
export function keyChar(e: KeyboardEvent): number | undefined {
  const altGr = e.getModifierState('AltGraph');
  if (e.altKey && !altGr) return undefined;
  if (e.key.length !== 1) return CONTROL_CHARS[e.key];
  if (e.ctrlKey && !altGr) return /[a-z]/i.test(e.key) ? e.key.charCodeAt(0) & 0x1F : undefined;
  return e.key.charCodeAt(0);
}
