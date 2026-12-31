import type { Emulator } from '../../emulator';
import { getLocalePresets } from '../../../regional-settings';
import { ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_PARAMETER } from '../types';
import { localePreset } from './locale-info';

const ENGLISH_US = 0x0409;
const LINGUISTIC_IGNORECASE = 0x10, NORM_IGNORECASE = 1;

/** Functions that take the name of a locale, such as "ja-JP", instead of its number */
export function registerLocaleNames(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL'), { memory } = emu;

  /** Null stands for the user's locale, an empty name for the invariant one */
  const localeOf = (address: number): number | null => {
    if (!address) return emu.configuredLcid;
    const name = memory.readUTF16String(address).toLowerCase();
    if (!name) return ENGLISH_US;
    const presets = getLocalePresets(), language = name.split('-')[0];
    return (presets.find(preset => preset.isoTag.toLowerCase() === name) ?? (name === language ? presets.find(preset => preset.isoTag.toLowerCase().startsWith(`${language}-`)) : null))?.localeId ?? null;
  };
  const giveName = (locale: number, buffer: number, size: number): number => {
    const name = localePreset(emu, locale).isoTag;
    if (!size) return name.length + 1;
    if (size <= name.length) { emu.lastError = ERROR_INSUFFICIENT_BUFFER; return 0; }
    memory.writeUTF16String(buffer, name);
    return name.length + 1;
  };
  const withLocale = (call: (locale: number) => number) => () => {
    const locale = localeOf(emu.readArg(0));
    if (locale !== null) return call(locale);
    emu.lastError = ERROR_INVALID_PARAMETER;
    return 0;
  };
  const arg = (index: number) => emu.readArg(index);

  kernel32.register('LCIDToLocaleName', 4, () => giveName(arg(0), arg(1), arg(2))); // (locale, buffer, size, flags)
  kernel32.register('GetUserDefaultLocaleName', 2, () => giveName(emu.configuredLcid, arg(0), arg(1)));
  kernel32.register('GetSystemDefaultLocaleName', 2, () => giveName(emu.configuredLcid, arg(0), arg(1)));
  kernel32.register('LocaleNameToLCID', 2, withLocale(locale => locale));
  kernel32.register('IsValidLocaleName', 1, () => (localeOf(arg(0)) === null ? 0 : 1));
  kernel32.register('GetThreadUILanguage', 0, () => emu.configuredLcid & 0xFFFF);
  kernel32.register('GetLocaleInfoEx', 4, withLocale(locale => emu.callApi('KERNEL32.DLL:GetLocaleInfoW', locale, arg(1), arg(2), arg(3))));
  // (locale, flags, source, its length, target, its size, version, reserved, sort handle)
  kernel32.register('LCMapStringEx', 9, withLocale(locale => emu.callApi('KERNEL32.DLL:LCMapStringW', locale, arg(1), arg(2), arg(3), arg(4), arg(5))));
  // (locale, flags, first, its length, second, its length, version, reserved, parameter)
  kernel32.register('CompareStringEx', 9, withLocale(locale => {
    const flags = arg(1) & LINGUISTIC_IGNORECASE ? arg(1) | NORM_IGNORECASE : arg(1);
    return emu.callApi('KERNEL32.DLL:CompareStringW', locale, flags, arg(2), arg(3), arg(4), arg(5));
  }));
}
