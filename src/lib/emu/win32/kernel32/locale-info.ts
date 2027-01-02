import type { Emulator } from '../../emulator';
import { encodeMBCS, getAnsiCodePage } from '../../memory';
import { getLocalePreset, getLocalePresets, type LocalePreset } from '../../../regional-settings';

/** Names of languages and countries in three letters; the first is for languages not listed */
const ABBREVIATIONS: Record<number, { language: string; country: string; dialCode: string }> = {
  0x0409: { language: 'ENU', country: 'USA', dialCode: '1' }, 0x040C: { language: 'FRA', country: 'FRA', dialCode: '33' },
  0x0407: { language: 'DEU', country: 'DEU', dialCode: '49' }, 0x0C0A: { language: 'ESN', country: 'ESP', dialCode: '34' },
  0x0411: { language: 'JPN', country: 'JPN', dialCode: '81' }, 0x0804: { language: 'CHS', country: 'CHN', dialCode: '86' },
  0x0416: { language: 'PTB', country: 'BRA', dialCode: '55' }, 0x0410: { language: 'ITA', country: 'ITA', dialCode: '39' },
  0x0415: { language: 'PLK', country: 'POL', dialCode: '48' }, 0x0412: { language: 'KOR', country: 'KOR', dialCode: '82' },
};
const ENGLISH_US = 0x0409;
const LANG_NEUTRAL = 0, SUBLANG_DEFAULTS = [0, 1, 2]; // neutral, user default, system default

/** Settings of a locale; those of the user when it stands for the default one or is not known */
export function localePreset(emu: Emulator, locale: number): LocalePreset {
  const language = locale & 0xFFFF, primary = language & 0x3FF;
  if (primary === LANG_NEUTRAL && SUBLANG_DEFAULTS.includes(language >> 10)) return getLocalePreset(emu.configuredLcid);
  const presets = getLocalePresets();
  return presets.find(preset => preset.localeId === language) ?? presets.find(preset => preset.langPrimary === primary) ?? getLocalePreset(emu.configuredLcid);
}

const WINDOWS_1252 = 1252;
/** What GetACP returns: programs whose own code page is not known get that of the regional settings */
export function systemCodePage(emu: Emulator): number {
  const codePage = getAnsiCodePage();
  return codePage === WINDOWS_1252 ? getLocalePreset(emu.configuredLcid).ansiCodePage : codePage;
}

const hex4 = (value: number) => value.toString(16).padStart(4, '0');

/** Values of the LCTYPEs */
function localeValues(preset: LocalePreset): Record<number, string> {
  const short = ABBREVIATIONS[preset.localeId] ?? ABBREVIATIONS[ENGLISH_US];
  const [englishLanguage, englishCountry = ''] = preset.name.split(/\s*[()]/);
  const [isoLanguage, isoCountry = ''] = preset.isoTag.split('-').map((part, i, all) => i && i < all.length - 1 ? '' : part).filter(Boolean);
  const order = /^d/i.test(preset.shortDate) ? '1' : /^y/i.test(preset.shortDate) ? '2' : '0';
  const values: Record<number, string> = {
    0x0001: hex4(preset.localeId), // LOCALE_ILANGUAGE
    0x0002: preset.name, // LOCALE_SLANGUAGE
    0x0003: short.language, // LOCALE_SABBREVLANGNAME
    0x0004: preset.langName ?? englishLanguage, // LOCALE_SNATIVELANGNAME
    0x0005: short.dialCode, // LOCALE_ICOUNTRY
    0x0006: englishCountry, // LOCALE_SCOUNTRY
    0x0007: short.country, // LOCALE_SABBREVCTRYNAME
    0x0008: preset.countryName ?? englishCountry, // LOCALE_SNATIVECTRYNAME
    0x0009: hex4(preset.localeId), // LOCALE_IDEFAULTLANGUAGE
    0x000A: short.dialCode, // LOCALE_IDEFAULTCOUNTRY
    0x000B: String(preset.oemCodePage), // LOCALE_IDEFAULTCODEPAGE
    0x000C: preset.listSep, // LOCALE_SLIST
    0x000D: preset.measure, // LOCALE_IMEASURE
    0x000E: preset.decimalSep, // LOCALE_SDECIMAL
    0x000F: preset.thousandsSep, // LOCALE_STHOUSAND
    0x0010: preset.grouping, // LOCALE_SGROUPING
    0x0011: preset.iDigits, // LOCALE_IDIGITS
    0x0012: preset.iLZero, // LOCALE_ILZERO
    0x0013: '0123456789', // LOCALE_SNATIVEDIGITS
    0x0014: preset.currencySym ?? '$', // LOCALE_SCURRENCY
    0x0016: preset.decimalSep, // LOCALE_SMONDECIMALSEP
    0x0017: preset.thousandsSep, // LOCALE_SMONTHOUSANDSEP
    0x0018: preset.grouping, // LOCALE_SMONGROUPING
    0x0019: preset.iDigits, // LOCALE_ICURRDIGITS
    0x001A: preset.iDigits, // LOCALE_IINTLCURRDIGITS
    0x001B: '0', // LOCALE_ICURRENCY
    0x001C: '0', // LOCALE_INEGCURR
    0x001D: preset.dateSep, // LOCALE_SDATE
    0x001E: preset.timeSep, // LOCALE_STIME
    0x001F: preset.shortDate, // LOCALE_SSHORTDATE
    0x0020: preset.longDate, // LOCALE_SLONGDATE
    0x0021: order, // LOCALE_IDATE
    0x0022: order, // LOCALE_ILDATE
    0x0023: preset.iTime, // LOCALE_ITIME
    0x0024: /yyyy/i.test(preset.shortDate) ? '1' : '0', // LOCALE_ICENTURY
    0x0025: preset.iTLZero, // LOCALE_ITLZERO
    0x0026: /dd/.test(preset.shortDate) ? '1' : '0', // LOCALE_IDAYLZERO
    0x0027: /MM/.test(preset.shortDate) ? '1' : '0', // LOCALE_IMONLZERO
    0x0028: preset.am, // LOCALE_S1159
    0x0029: preset.pm, // LOCALE_S2359
    0x0050: '', // LOCALE_SPOSITIVESIGN
    0x0051: '-', // LOCALE_SNEGATIVESIGN
    0x0059: isoLanguage, // LOCALE_SISO639LANGNAME
    0x005A: isoCountry, // LOCALE_SISO3166CTRYNAME
    0x005C: preset.isoTag, // LOCALE_SNAME
    0x1001: englishLanguage, // LOCALE_SENGLANGUAGE
    0x1002: englishCountry, // LOCALE_SENGCOUNTRY
    0x1003: preset.timeFormat, // LOCALE_STIMEFORMAT
    0x1004: String(preset.ansiCodePage), // LOCALE_IDEFAULTANSICODEPAGE
    0x1005: /^t/.test(preset.timeFormat) ? '1' : '0', // LOCALE_ITIMEMARKPOSN
    0x1009: '1', // LOCALE_ICALENDARTYPE
    0x100B: '0', // LOCALE_IOPTIONALCALENDAR
    0x100C: '6', // LOCALE_IFIRSTDAYOFWEEK
    0x100D: '0', // LOCALE_IFIRSTWEEKOFYEAR
    0x1010: '1', // LOCALE_INEGNUMBER
  };
  preset.dayNames.forEach((name, i) => { values[0x002A + i] = name; }); // LOCALE_SDAYNAME1, Monday
  preset.dayAbbr.forEach((name, i) => { values[0x0031 + i] = name; }); // LOCALE_SABBREVDAYNAME1
  preset.monthNames.forEach((name, i) => { values[0x0038 + i] = name; }); // LOCALE_SMONTHNAME1
  preset.monthAbbr.forEach((name, i) => { values[0x0044 + i] = name; }); // LOCALE_SABBREVMONTHNAME1
  return values;
}

const LOCALE_RETURN_NUMBER = 0x20000000;
/** Hexadecimal numbers written as text */
const HEXADECIMAL = [0x0001, 0x0009];
const ERROR_INSUFFICIENT_BUFFER = 122, ERROR_INVALID_FLAGS = 1004;

export function registerLocaleInfo(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL'), { memory } = emu;
  for (const wide of [false, true]) {
    kernel32.register(`GetLocaleInfo${wide ? 'W' : 'A'}`, 4, () => { // (locale, type, buffer, size in characters)
      const type = emu.readArg(1), key = type & 0xFFFF, buffer = emu.readArg(2), size = emu.readArg(3);
      const text = localeValues(localePreset(emu, emu.readArg(0)))[key];
      if (text === undefined) { emu.lastError = ERROR_INVALID_FLAGS; return 0; }
      const isNumber = !!(type & LOCALE_RETURN_NUMBER), bytes = wide ? null : encodeMBCS(text);
      const length = isNumber ? (wide ? 2 : 4) : (bytes?.length ?? text.length) + 1;
      if (!size) return length;
      if (!buffer || size < length) { emu.lastError = ERROR_INSUFFICIENT_BUFFER; return 0; }
      if (isNumber) memory.writeU32(buffer, parseInt(text, HEXADECIMAL.includes(key) ? 16 : 10) || 0);
      else if (bytes) {
        memory.copyFrom(buffer, bytes);
        memory.writeU8(buffer + bytes.length, 0);
      } else memory.writeUTF16String(buffer, text);
      return length;
    });
  }
}
