import type { Emulator } from '../../emulator';
import type { LocalePreset } from '../../../regional-settings';
import { localePreset } from '../kernel32/locale-info';
import { formatNumber, localeNumberFormat } from '../kernel32/number-format';
import { allocBstr } from './bstr';
import { DISP_E_TYPEMISMATCH, E_INVALIDARG, S_OK, TYPE_E_BUFFERTOOSMALL, VT } from './constants';
import { plainNumber, readScalar, textToNumber } from './convert';
import { decimalFromNumber, decimalText, parseDecimal, readDecimal, type Decimal } from './decimal';
import { fillDate, generalDateText, longDateText, shortDateText, timeText, type Week } from './format-date';
import { fillNumber, splitFormat, type Piece } from './format-number';
import { variantData } from './variant';

const NAMED: Record<string, string> = {
  fixed: '0.00', standard: '#,##0.00', percent: '0.00%', scientific: '0.00E+00',
  'medium date': 'dd-mmm-yy', 'medium time': 'hh:nn AM/PM', 'short time': 'hh:nn',
};
const ANSWERS: Record<string, [string, string]> = { 'yes/no': ['Yes', 'No'], 'true/false': ['True', 'False'], 'on/off': ['On', 'Off'] };
const DATES: Record<string, (date: number, preset: LocalePreset) => string> = {
  'general date': generalDateText, 'long date': longDateText, 'short date': shortDateText, 'long time': timeText,
};

interface Value { type: number; text: string | null; number: number; exact: Decimal | null }

type Kind = 'number' | 'date' | 'text';
/** What a format is for shows in its first character that has a meaning */
function kindOf(sections: Piece[][]): Kind | null {
  for (const section of sections) {
    for (let i = 0; i < section.length; i++) {
      const { text, literal } = section[i];
      if (literal) continue;
      const rest = section.slice(i, i + 5).map(piece => (piece.literal ? ' ' : piece.text)).join('');
      if (/^([0#.%]|e[+-])/i.test(rest)) return 'number';
      if (/^[@&<>!]/.test(text)) return 'text';
      if (/^([cdhmnqswy]|ttttt|am\/pm|ampm|a\/p)/i.test(rest)) return 'date';
    }
  }
  return null;
}

/** @ and & take one character each, from the end of the text or, after !, from its start */
function fillText(section: Piece[], given: string): string {
  const has = (sign: string) => section.some(({ text, literal }) => !literal && text === sign);
  const text = has('<') ? given.toLowerCase() : has('>') ? given.toUpperCase() : given;
  const isPlace = ({ text: sign, literal }: Piece) => !literal && (sign === '@' || sign === '&');
  const places = section.filter(isPlace).length, blank = Math.max(places - text.length, 0), fromStart = has('!');
  let place = 0, next = 0, out = '';
  for (const piece of section) {
    if (!isPlace(piece)) {
      if (piece.literal || !/[<>!]/.test(piece.text)) out += piece.text;
      continue;
    }
    const empty = fromStart ? place >= text.length : place < blank;
    place++;
    out += empty ? (piece.text === '@' ? ' ' : '') : text[next++];
  }
  return out + text.slice(next);
}

export function formatValue(value: Value, format: string, week: Week, preset: LocalePreset): string | null {
  const isNull = value.type === VT.NULL, name = format.trim().toLowerCase();
  const plain = (): string => value.text ?? (isNull ? '' : value.type === VT.BOOL ? (value.number ? 'True' : 'False')
    : value.type === VT.DATE ? generalDateText(value.number, preset) : value.exact ? decimalText(value.exact).replace('.', preset.decimalSep) : '');
  if (!format) return plain();
  const isNumber = value.exact !== null;
  if (name === 'general number') return isNull || !isNumber ? plain() : decimalText(value.exact!).replace('.', preset.decimalSep);
  if (name === 'currency') return isNull || !isNumber ? plain() : currencyText(value.exact!, null, preset);
  if (name in ANSWERS) return isNull || !isNumber ? plain() : ANSWERS[name][value.number ? 0 : 1];
  if (name in DATES) return isNull || !isNumber ? plain() : DATES[name](value.number, preset);
  const sections = splitFormat(NAMED[name] ?? format), kind = kindOf(sections), literalOnly = (section: Piece[]) => section.map(({ text }) => text).join('');
  if (kind === 'text') {
    const text = plain();
    return fillText(!text && sections[1]?.length ? sections[1] : sections[0], text);
  }
  if (isNull) return sections[3] ? (kind === 'number' ? fillNumber(sections[3], { digits: 0n, scale: 0 }, preset).text : literalOnly(sections[3])) : '';
  if (!isNumber) return plain(); // text that is no number stays as it is
  if (kind === 'date') return fillDate(sections[0], value.number, preset, week);
  const negative = value.exact!.digits < 0n;
  if (!value.exact!.digits && sections[2]?.length) return fillNumber(sections[2], value.exact!, preset).text;
  const fill = (section: Piece[]) => (kind || section.some(({ literal, text }) => !literal && /[0#]/.test(text)) ? fillNumber(section, value.exact!, preset) : { text: literalOnly(section), zero: false });
  if (negative && sections[1]?.length) return fill(sections[1]).text;
  if (!sections[0].length && sections.length > 1) return '';
  const { text, zero } = fill(sections[0]);
  return negative && !zero ? `-${text}` : text;
}

interface Amount { digits: number; leadingZero: number; parentheses: number; grouped: number }
const DEFAULT = -2, NO = 0;

/** A number with the settings of the locale, except those that the caller gives */
function amountText(value: Decimal, { digits, leadingZero, parentheses, grouped }: Amount, preset: LocalePreset, defaultParentheses = false): [string, boolean] {
  const usual = localeNumberFormat(preset);
  const text = formatNumber(decimalText(value), {
    ...usual, digits: digits < 0 ? usual.digits : digits, leadingZero: leadingZero === DEFAULT ? usual.leadingZero : leadingZero !== NO,
    groups: grouped === NO ? [] : usual.groups, repeat: grouped !== NO && usual.repeat,
  }) ?? '';
  const negative = text.startsWith('-');
  return [negative ? text.slice(1) : text, negative && (parentheses === DEFAULT ? defaultParentheses : parentheses !== NO)];
}
const signed = (value: Decimal, settings: Amount, preset: LocalePreset, before = '', after = '', defaultParentheses = false): string => {
  const [text, bracketed] = amountText(value, settings, preset, defaultParentheses), isZero = !/[1-9]/.test(text);
  const amount = before + text + after;
  return value.digits >= 0n || isZero ? amount : bracketed ? `(${amount})` : `-${amount}`;
};
const USUAL: Amount = { digits: -1, leadingZero: DEFAULT, parentheses: DEFAULT, grouped: DEFAULT };
/** The locales here put the sign of the currency first, and amounts below zero in parentheses */
const currencyText = (value: Decimal, settings: Amount | null, preset: LocalePreset): string => signed(value, settings ?? USUAL, preset, preset.currencySym ?? '$', '', true);

// Our own form of a format made into tokens: its length, the two settings of the week, and the text
const TOKENS_SIZE = 0, TOKENS_DAY = 4, TOKENS_WEEK = 5, TOKENS_TEXT = 6;
const MONDAY_FIRST = 1;

export function registerVariantFormat(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu;
  const arg = (i: number) => emu.readArg(i), signedArg = (i: number) => emu.readArg(i) | 0;

  const valueOf = (variant: number, preset: LocalePreset, asDate = false): Value | null => {
    const { type, at } = variantData(emu, variant);
    if (type === VT.NULL) return { type, text: null, number: 0, exact: null };
    if (type === VT.DECIMAL) { const exact = readDecimal(emu, at); return { type, text: null, number: Number(decimalText(exact)), exact }; }
    const scalar = readScalar(emu, type, at);
    if (scalar === null) return null;
    if (typeof scalar === 'number') return { type, text: type === VT.EMPTY ? '' : null, number: scalar, exact: decimalFromNumber(scalar, type === VT.R4) };
    const number = textToNumber(emu, scalar, asDate ? VT.DATE : VT.R8, preset.localeId);
    return { type, text: scalar, number, exact: Number.isNaN(number) ? null : asDate ? decimalFromNumber(number) : parseDecimal(plainNumber(scalar, preset)) ?? decimalFromNumber(number) };
  };
  const answer = (result: number, text: string | null): number => {
    if (!result) return E_INVALIDARG;
    memory.writeU32(result, text ? allocBstr(emu, text) : 0);
    return text === null ? DISP_E_TYPEMISMATCH : S_OK;
  };
  const format = (variant: number, picture: string, week: Week, locale: number, result: number): number => {
    const preset = localePreset(emu, locale), name = picture.trim().toLowerCase();
    const asDate = name in DATES || (!(name in ANSWERS) && kindOf(splitFormat(NAMED[name] ?? picture)) === 'date' && name !== 'currency' && name !== 'general number');
    const value = valueOf(variant, preset, asDate);
    return answer(result, value && formatValue(value, picture, week, preset));
  };

  oleaut32.register('VarFormat', 6, () => // (value, format, first day, first week, flags, result)
    (arg(2) > 7 || arg(3) > 3 ? E_INVALIDARG : format(arg(0), arg(1) ? memory.readUTF16String(arg(1)) : '', { firstDay: arg(2), firstWeek: arg(3) }, 0, arg(5))));

  oleaut32.register('VarTokenizeFormatString', 7, () => { // (format, tokens, size, first day, first week, locale, used size)
    const text = arg(0) ? memory.readUTF16String(arg(0)) : '', size = TOKENS_TEXT + (text.length + 1) * 2;
    if (arg(3) > 7 || arg(4) > 3) return E_INVALIDARG;
    if (arg(6)) memory.writeU32(arg(6), size);
    if (arg(2) < size) return TYPE_E_BUFFERTOOSMALL;
    memory.writeU32(arg(1) + TOKENS_SIZE, size);
    memory.writeU8(arg(1) + TOKENS_DAY, arg(3));
    memory.writeU8(arg(1) + TOKENS_WEEK, arg(4));
    memory.writeUTF16String(arg(1) + TOKENS_TEXT, text);
    return S_OK;
  });
  oleaut32.register('VarFormatFromTokens', 6, () => // (value, format, tokens, flags, result, locale)
    format(arg(0), memory.readUTF16String(arg(2) + TOKENS_TEXT), { firstDay: memory.readU8(arg(2) + TOKENS_DAY), firstWeek: memory.readU8(arg(2) + TOKENS_WEEK) }, arg(5), arg(4)));

  const NAMED_DATES = ['general date', 'long date', 'short date', 'long time', 'short time'];
  oleaut32.register('VarFormatDateTime', 4, () => { // (value, which form, flags, result)
    const name = NAMED_DATES[arg(1)];
    if (!name) return E_INVALIDARG;
    const value = valueOf(arg(0), localePreset(emu, 0), true);
    return value?.exact ? format(arg(0), name, { firstDay: 0, firstWeek: 0 }, 0, arg(3)) : DISP_E_TYPEMISMATCH;
  });

  const amount = (write: (value: Decimal, settings: Amount, preset: LocalePreset) => string) => () => { // (value, digits, leading zero, parentheses, groups, flags, result)
    const preset = localePreset(emu, 0), value = valueOf(arg(0), preset);
    if (!value?.exact) return DISP_E_TYPEMISMATCH;
    if (signedArg(1) < -1) return E_INVALIDARG;
    return answer(arg(6), write(value.exact, { digits: signedArg(1), leadingZero: signedArg(2), parentheses: signedArg(3), grouped: signedArg(4) }, preset));
  };
  oleaut32.register('VarFormatNumber', 7, amount((value, settings, preset) => signed(value, settings, preset)));
  oleaut32.register('VarFormatPercent', 7, amount((value, settings, preset) => signed({ digits: value.digits * 100n, scale: value.scale }, settings, preset, '', '%')));
  oleaut32.register('VarFormatCurrency', 7, amount(currencyText));

  oleaut32.register('VarWeekdayName', 5, () => { // (day, short, first day of the week, flags, result)
    const day = signedArg(0), first = signedArg(2), preset = localePreset(emu, 0);
    if (day < 1 || day > 7 || first < 0 || first > 7) return E_INVALIDARG;
    const fromSunday = ((first || 1) - 1 + day - 1) % 7;
    return answer(arg(4), (arg(1) ? preset.dayAbbr : preset.dayNames)[(fromSunday + 7 - MONDAY_FIRST) % 7]);
  });
  oleaut32.register('VarMonthName', 4, () => { // (month, short, flags, result)
    const month = signedArg(0), preset = localePreset(emu, 0);
    return month < 1 || month > 12 ? E_INVALIDARG : answer(arg(3), (arg(1) ? preset.monthAbbr : preset.monthNames)[month - 1]);
  });
}
