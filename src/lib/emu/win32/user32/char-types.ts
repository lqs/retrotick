import type { Emulator } from '../../emulator';
import { decodeMBCS } from '../../memory';

/** IsCharAlpha and its relatives */
export function registerCharTypes(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');
  const isLower = (char: string) => char !== char.toUpperCase() && char === char.toLowerCase();
  const isUpper = (char: string) => char !== char.toLowerCase() && char === char.toUpperCase();
  const tests: Record<string, (char: string) => boolean> = {
    IsCharAlpha: char => /\p{L}/u.test(char), IsCharAlphaNumeric: char => /[\p{L}\p{Nd}]/u.test(char), IsCharLower: isLower, IsCharUpper: isUpper,
  };
  for (const [name, test] of Object.entries(tests)) {
    user32.register(name + 'A', 1, () => (test(decodeMBCS(Uint8Array.of(emu.readArg(0) & 0xFF))) ? 1 : 0));
    user32.register(name + 'W', 1, () => (test(String.fromCharCode(emu.readArg(0) & 0xFFFF)) ? 1 : 0));
  }
}
