import type { Emulator, Win16Module } from '../../emulator';
import { WIN_INI, iniNumber, iniSectionNames, iniString, writeIni } from '../../ini-files';

export function registerKernelProfile(kernel: Win16Module, emu: Emulator): void {
  const text = (farPtr: number): string | null => (farPtr ? emu.memory.readCString(emu.resolveFarPtr(farPtr)) : null);
  /** The default is a signed word */
  const number = (file: string, section: number, key: number, fallback: number) =>
    iniNumber(emu, file, text(section) ?? '', text(key) ?? '', fallback << 16 >> 16);

  kernel.register('GetProfileInt', 10, () => { // (section, key, default)
    const [section, key, fallback] = emu.readPascalArgs16([4, 4, 2]);
    return number(WIN_INI, section, key, fallback);
  }, 57);

  kernel.register('GetProfileString', 18, () => { // (section, key, default, buffer, size)
    const [section, key, fallback, buffer, size] = emu.readPascalArgs16([4, 4, 4, 4, 2]);
    return iniString(emu, { file: WIN_INI, section: text(section), key: text(key), fallback: text(fallback) ?? '', buffer: emu.resolveFarPtr(buffer), size });
  }, 58);

  kernel.register('WriteProfileString', 12, () => { // (section, key, value)
    const [section, key, value] = emu.readPascalArgs16([4, 4, 4]);
    return writeIni(emu, WIN_INI, text(section), text(key), text(value));
  }, 59);

  kernel.register('GetPrivateProfileInt', 14, () => { // (section, key, default, file)
    const [section, key, fallback, file] = emu.readPascalArgs16([4, 4, 2, 4]);
    return number(text(file) ?? WIN_INI, section, key, fallback);
  }, 127);

  kernel.register('GetPrivateProfileString', 22, () => { // (section, key, default, buffer, size, file)
    const [section, key, fallback, buffer, size, file] = emu.readPascalArgs16([4, 4, 4, 4, 2, 4]);
    return iniString(emu, {
      file: text(file) ?? WIN_INI, section: text(section), key: text(key), fallback: text(fallback) ?? '', buffer: emu.resolveFarPtr(buffer), size,
    });
  }, 128);

  kernel.register('WritePrivateProfileString', 16, () => { // (section, key, value, file)
    const [section, key, value, file] = emu.readPascalArgs16([4, 4, 4, 4]);
    return writeIni(emu, text(file) ?? WIN_INI, text(section), text(key), text(value));
  }, 129);

  kernel.register('GetProfileSectionNames', 6, () => { // (buffer, size)
    const [buffer, size] = emu.readPascalArgs16([4, 2]);
    return iniSectionNames(emu, WIN_INI, emu.resolveFarPtr(buffer), size);
  }, 142);

  kernel.register('GetPrivateProfileSectionNames', 10, () => { // (buffer, size, file)
    const [buffer, size, file] = emu.readPascalArgs16([4, 2, 4]);
    return iniSectionNames(emu, text(file) ?? WIN_INI, emu.resolveFarPtr(buffer), size);
  }, 143);
}
