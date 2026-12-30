import type { Emulator } from '../../emulator';
import { WIN_INI, iniNumber, iniSection, iniSectionNames, iniString, useIniFile, writeIni, writeIniSection } from '../../ini-files';

/** Checksum that follows the bytes of a structure stored as hexadecimal digits */
const checksum = (bytes: number[]) => bytes.reduce((sum, byte) => (sum + byte) & 0xFF, 0);
const toHex = (byte: number) => byte.toString(16).toUpperCase().padStart(2, '0');

export function registerProfile(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');
  const arg = (index: number) => emu.readArg(index);

  for (const wide of [false, true]) {
    const add = (name: string, args: number, handler: () => number | undefined) => kernel32.register(name + (wide ? 'W' : 'A'), args, handler);
    const text = (index: number): string | null => {
      const ptr = arg(index);
      if (!ptr) return null;
      return wide ? emu.memory.readUTF16String(ptr) : emu.memory.readCString(ptr);
    };
    const file = (index: number) => text(index) ?? WIN_INI;

    // The first group works on WIN.INI, the "private" one on the file it names

    const string = (name: string) => iniString(emu, {
      file: name, section: text(0), key: text(1), fallback: text(2) ?? '', buffer: arg(3), size: arg(4), wide,
    });
    add('GetProfileString', 5, () => string(WIN_INI));
    add('GetPrivateProfileString', 6, () => string(file(5)));

    const number = (name: string) => iniNumber(emu, name, text(0) ?? '', text(1) ?? '', arg(2));
    add('GetProfileInt', 3, () => number(WIN_INI));
    add('GetPrivateProfileInt', 4, () => number(file(3)));

    add('WriteProfileString', 3, () => writeIni(emu, WIN_INI, text(0), text(1), text(2)));
    add('WritePrivateProfileString', 4, () => writeIni(emu, file(3), text(0), text(1), text(2)));

    add('GetProfileSection', 3, () => iniSection(emu, WIN_INI, text(0) ?? '', arg(1), arg(2), wide));
    add('GetPrivateProfileSection', 4, () => iniSection(emu, file(3), text(0) ?? '', arg(1), arg(2), wide));
    const writeSection = (name: string) => {
      const lines: string[] = [];
      for (let at = arg(1); at;) {
        const line = wide ? emu.memory.readUTF16String(at) : emu.memory.readCString(at);
        if (!line) break;
        lines.push(line);
        at += wide ? line.length * 2 + 2 : emu.memory.cStringLength(at) + 1;
      }
      return writeIniSection(emu, name, text(0) ?? '', arg(1) ? lines : null);
    };
    add('WriteProfileSection', 2, () => writeSection(WIN_INI));
    add('WritePrivateProfileSection', 3, () => writeSection(file(2)));

    add('GetPrivateProfileSectionNames', 3, () => iniSectionNames(emu, file(2), arg(0), arg(1), wide));

    add('WritePrivateProfileStruct', 5, () => { // (section, key, struct, size, file)
      const bytes = Array.from({ length: arg(3) }, (_, i) => emu.memory.readU8(arg(2) + i));
      return writeIni(emu, file(4), text(0), text(1), arg(2) ? [...bytes, checksum(bytes)].map(toHex).join('') : null);
    });
    add('GetPrivateProfileStruct', 5, () => {
      const section = text(0) ?? '', key = text(1) ?? '', target = arg(2), size = arg(3);
      return useIniFile(emu, file(4), ini => {
        const bytes = (ini.get(section, key)?.match(/../g) ?? []).map(digits => parseInt(digits, 16));
        if (bytes.length !== size + 1 || bytes.pop() !== checksum(bytes)) return 0;
        emu.memory.copyFrom(target, Uint8Array.from(bytes));
        return 1;
      });
    });
  }
}
