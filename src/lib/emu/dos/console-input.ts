import type { Emulator } from '../emulator';
import { popBdaKey, peekBdaKey } from './keyboard';
import { teletypeOutput } from './video';

type Cpu = Emulator['cpu'];

const INT_SIZE = 2;
const KEY_BACKSPACE = 0x08, KEY_ENTER = 0x0D, KEY_ESCAPE = 0x1B, KEY_EXTENDED = 0xE0;

/** Repeat the current INT once an interrupt has arrived; timers keep running meanwhile. */
export function waitForInterrupt(cpu: Cpu, emu: Emulator): void {
  if (!emu.isDOS) return;
  cpu.eip -= INT_SIZE;
  emu._dosHalted = true;
}

export function hasConsoleKey(emu: Emulator): boolean {
  return emu._dosExtKeyPending !== undefined || peekBdaKey(emu) !== null;
}

/** Next character as DOS delivers it: extended keys are 0 followed by their scan code */
export function readConsoleKey(emu: Emulator): number | undefined {
  const pending = emu._dosExtKeyPending;
  if (pending !== undefined) {
    emu._dosExtKeyPending = undefined;
    return pending;
  }
  const key = popBdaKey(emu);
  if (!key) return undefined;
  if (key.ascii !== 0 && key.ascii !== KEY_EXTENDED) return key.ascii;
  emu._dosExtKeyPending = key.scan;
  return 0;
}

/**
 * Collect an edited line with echo. Returns its characters without the final CR once
 * Enter is pressed, or undefined while the line is incomplete.
 */
export function readConsoleLine(cpu: Cpu, emu: Emulator, maxLength: number): number[] | undefined {
  const line = emu._dosInputLine;
  const erase = () => {
    line.pop();
    for (const ch of [KEY_BACKSPACE, 0x20, KEY_BACKSPACE]) teletypeOutput(cpu, emu, ch);
  };
  for (let key = readConsoleKey(emu); key !== undefined; key = readConsoleKey(emu)) {
    if (key === KEY_ENTER) {
      teletypeOutput(cpu, emu, KEY_ENTER);
      emu._dosInputLine = [];
      return line;
    }
    if (key === 0) emu._dosExtKeyPending = undefined; // editing keys are not supported
    else if (key === KEY_BACKSPACE) { if (line.length) erase(); }
    else if (key === KEY_ESCAPE) { while (line.length) erase(); }
    else if (line.length < maxLength) { line.push(key); teletypeOutput(cpu, emu, key); }
  }
  return undefined;
}
