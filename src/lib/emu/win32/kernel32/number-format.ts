import type { Emulator } from '../../emulator';
import type { LocalePreset } from '../../../regional-settings';
import { localePreset } from './locale-info';

const ERROR_INSUFFICIENT_BUFFER = 122, ERROR_INVALID_PARAMETER = 87;
/** Offsets in NUMBERFMT */
const NUMDIGITS = 0, LEADINGZERO = 4, GROUPING = 8, DECIMALSEP = 12, THOUSANDSEP = 16, NEGATIVEORDER = 20;
/** NegativeOrder: (1.1) -1.1 - 1.1 1.1- 1.1 - */
const NEGATIVE_FORMS = [['(', ')'], ['-', ''], ['- ', ''], ['', '-'], ['', ' -']];

export interface NumberFormat { digits: number; leadingZero: boolean; groups: number[]; repeat: boolean; decimalSep: string; thousandsSep: string; negativeOrder: number }

/** Add one to a string of digits */
function increment(digits: string): string {
  const nines = digits.length - digits.replace(/9+$/, '').length;
  const head = digits.slice(0, digits.length - nines);
  return (head ? head.slice(0, -1) + (Number(head[head.length - 1]) + 1) : '1') + '0'.repeat(nines);
}

function group(whole: string, { groups, repeat, thousandsSep }: NumberFormat): string {
  const parts: string[] = [];
  let rest = whole;
  for (let i = 0; rest; i++) {
    const size = i < groups.length ? groups[i] : repeat ? groups[groups.length - 1] ?? 0 : 0;
    if (!size || rest.length <= size) break;
    parts.unshift(rest.slice(-size));
    rest = rest.slice(0, -size);
  }
  return [rest, ...parts].join(thousandsSep);
}

export function formatNumber(value: string, format: NumberFormat): string | null {
  const match = /^(-?)(\d*)(?:\.(\d*))?$/.exec(value);
  if (!match || !(match[2] || match[3])) return null;
  let fraction = (match[3] ?? '').padEnd(format.digits + 1, '0');
  const roundUp = fraction[format.digits] >= '5';
  fraction = fraction.slice(0, format.digits);
  let all = match[2] + fraction;
  if (roundUp) all = increment(all).padStart(all.length, '0');
  const whole = all.slice(0, all.length - format.digits).replace(/^0+/, '');
  fraction = all.slice(all.length - format.digits);
  const number = (whole ? group(whole, format) : format.leadingZero || !format.digits ? '0' : '') + (format.digits ? format.decimalSep + fraction : '');
  const [before, after] = match[1] && /[1-9]/.test(all) ? NEGATIVE_FORMS[format.negativeOrder] ?? NEGATIVE_FORMS[1] : ['', ''];
  return before + number + after;
}

/** How numbers are written at a locale */
export function localeNumberFormat(preset: LocalePreset): NumberFormat {
  const groups = preset.grouping.split(';').map(Number), repeat = groups[groups.length - 1] === 0;
  return {
    digits: Number(preset.iDigits), leadingZero: preset.iLZero !== '0', groups: groups.filter(Boolean), repeat,
    decimalSep: preset.decimalSep, thousandsSep: preset.thousandsSep, negativeOrder: 1,
  };
}

export function registerNumberFormat(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL'), { memory } = emu;

  // GetNumberFormat(locale, flags, value, format, buffer, size)
  const getNumberFormat = (wide: boolean) => () => {
    const read = (address: number) => (wide ? memory.readUTF16String(address) : memory.readCString(address));
    const custom = emu.readArg(3), buffer = emu.readArg(4), size = emu.readArg(5);
    const field = (offset: number) => memory.readU32(custom + offset);
    const grouping = custom ? String(field(GROUPING)) : ''; // 3 is 1,234,567; 32 is 12,34,567; 30 is 1234,567
    const text = formatNumber(read(emu.readArg(2)), custom ? {
      digits: field(NUMDIGITS), leadingZero: field(LEADINGZERO) !== 0,
      groups: [...grouping].map(Number).filter(Boolean), repeat: !(grouping.length > 1 && grouping.endsWith('0')),
      decimalSep: read(field(DECIMALSEP)), thousandsSep: read(field(THOUSANDSEP)), negativeOrder: field(NEGATIVEORDER),
    } : localeNumberFormat(localePreset(emu, emu.readArg(0))));
    if (text === null) { emu.lastError = ERROR_INVALID_PARAMETER; return 0; }
    if (size === 0) return text.length + 1;
    if (size <= text.length) { emu.lastError = ERROR_INSUFFICIENT_BUFFER; return 0; }
    if (wide) memory.writeUTF16String(buffer, text); else memory.writeCString(buffer, text);
    return text.length + 1;
  };
  kernel32.register('GetNumberFormatA', 6, getNumberFormat(false));
  kernel32.register('GetNumberFormatW', 6, getNumberFormat(true));
}
