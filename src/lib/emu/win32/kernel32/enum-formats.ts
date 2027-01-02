import type { Emulator } from '../../emulator';
import type { LocalePreset } from '../../../regional-settings';
import { localePreset } from './locale-info';

const DATE_SHORTDATE = 1, DATE_LONGDATE = 2, DATE_YEARMONTH = 8;
const CAL_GREGORIAN = 1;

/** The same date written in other usual ways of the locale: the parts keep their order */
function shortDates({ shortDate, dateSep }: LocalePreset): string[] {
  const order = [...new Set(shortDate.toLowerCase().replace(/[^dmy]/g, ''))].join('') || 'mdy';
  const write = (day: string, month: string, year: string, separator: string) => [...order].map(part => ({ d: day, m: month, y: year })[part]!).join(separator);
  const other = dateSep === '-' ? '/' : '-';
  return [...new Set([
    shortDate, write('d', 'M', 'yyyy', dateSep), write('d', 'M', 'yy', dateSep), write('dd', 'MM', 'yy', dateSep), write('dd', 'MM', 'yyyy', dateSep),
    write('dd', 'MM', 'yyyy', other), 'yyyy-MM-dd',
  ])];
}

const longDates = ({ longDate }: LocalePreset): string[] =>
  [...new Set([longDate, longDate.replace(/^dddd,? |,? ?dddd$/, '').trim()])].filter(Boolean);

const yearMonths = ({ longDate }: LocalePreset): string[] =>
  [/^y/.test(longDate) ? longDate.replace(/(M+[^dM]*?)d.*$/, '$1').trim() : 'MMMM, yyyy'];

function times({ timeFormat }: LocalePreset): string[] {
  const clock = timeFormat.replace(/\s*t+\s*/, ''), rest = clock.replace(/^[hH]+/, '');
  return [...new Set([timeFormat, ...(/t/.test(timeFormat) ? [timeFormat.replace(/h+/i, 'hh')] : []), `H${rest}`, `HH${rest}`])];
}

/** The functions that tell a program in which ways dates and times can be written */
export function registerEnumFormats(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL'), { memory } = emu;
  const arg = (i: number) => emu.readArg(i);

  /** Calls the program with one string after the other until it has enough */
  const giveAll = (callback: number, texts: string[], wide: boolean, extra: number[]): number | undefined => {
    const [text, ...rest] = texts;
    if (text === undefined) return 1;
    const at = emu.allocHeap((text.length + 1) * 2);
    if (wide) memory.writeUTF16String(at, text); else memory.writeAnsi(at, text, (text.length + 1) * 2);
    return emu.tailCall(callback, [at, ...extra], goOn => (goOn ? giveAll(callback, rest, wide, extra) : 1));
  };
  const dates = (flags: number, locale: number): string[] => {
    const preset = localePreset(emu, locale);
    return flags & DATE_YEARMONTH ? yearMonths(preset) : flags & DATE_LONGDATE ? longDates(preset) : flags & DATE_SHORTDATE || !flags ? shortDates(preset) : [];
  };
  for (const wide of [false, true]) {
    const suffix = wide ? 'W' : 'A';
    // (callback, locale, flags)
    kernel32.register(`EnumDateFormats${suffix}`, 3, () => giveAll(arg(0), dates(arg(2), arg(1)), wide, []));
    kernel32.register(`EnumDateFormatsEx${suffix}`, 3, () => giveAll(arg(0), dates(arg(2), arg(1)), wide, [CAL_GREGORIAN]));
    kernel32.register(`EnumTimeFormats${suffix}`, 3, () => giveAll(arg(0), times(localePreset(emu, arg(1))), wide, []));
  }
}
