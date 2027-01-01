import type { Emulator } from '../../emulator';
import type { LocalePreset } from '../../../regional-settings';
import { localePreset } from '../kernel32/locale-info';
import { DISP_E_OVERFLOW, DISP_E_TYPEMISMATCH, E_INVALIDARG, S_OK, SIZEOF_VARIANT, VARIANT_DATA, VT } from './constants';
import { msToOleDate, writeNumber } from './convert';
import { decimalText, powerOfTen, writeDecimal, type Decimal } from './decimal';
import { dateParts } from './format-date';

// NUMPARSE
const NP_DIGITS = 0, NP_ALLOWED = 4, NP_FOUND = 8, NP_USED = 12, NP_BASE_SHIFT = 16, NP_POWER = 20;
const NUMPRS = {
  LEADING_WHITE: 0x1, TRAILING_WHITE: 0x2, LEADING_PLUS: 0x4, TRAILING_PLUS: 0x8, LEADING_MINUS: 0x10, TRAILING_MINUS: 0x20, HEX_OCT: 0x40,
  PARENS: 0x80, DECIMAL: 0x100, THOUSANDS: 0x200, CURRENCY: 0x400, EXPONENT: 0x800, USE_ALL: 0x1000, NEG: 0x10000, INEXACT: 0x20000,
} as const;
const INTEGERS: [number, bigint, bigint][] = [
  [VT.I1, -0x80n, 0x7Fn], [VT.UI1, 0n, 0xFFn], [VT.I2, -0x8000n, 0x7FFFn], [VT.UI2, 0n, 0xFFFFn],
  [VT.I4, -0x80000000n, 0x7FFFFFFFn], [VT.UI4, 0n, 0xFFFFFFFFn],
];
const SAFE_DIGITS = 15, CURRENCY_DIGITS = 4, MAX_DECIMAL_DIGITS = 28;
/** Offset of the day of the year behind the SYSTEMTIME of a UDATE */
const UDATE_YEAR_DAY = 16;

interface Parsed { digits: number[]; found: number; used: number; baseShift: number; power: number }

/** Read as much of a text as stands for a number, in the ways that are allowed */
export function parseNumber(text: string, allowed: number, room: number, preset: LocalePreset): Parsed | null {
  let at = 0, found = 0;
  const take = (flag: number, sign: string): boolean => {
    if (!(allowed & flag) || found & flag || !sign || !text.startsWith(sign, at)) return false;
    at += sign.length;
    found |= flag;
    return true;
  };
  const white = (flag: number) => { while (allowed & flag && /\s/.test(text[at] ?? '')) { at++; found |= flag; } };
  const currency = preset.currencySym ?? '$';
  white(NUMPRS.LEADING_WHITE);
  for (let more = true; more;) {
    more = false;
    if (!(found & (NUMPRS.LEADING_PLUS | NUMPRS.LEADING_MINUS | NUMPRS.PARENS))) more = take(NUMPRS.LEADING_MINUS, '-') || take(NUMPRS.LEADING_PLUS, '+') || take(NUMPRS.PARENS, '(');
    more = take(NUMPRS.CURRENCY, currency) || more;
    if (more) white(NUMPRS.LEADING_WHITE);
  }
  const radix = allowed & NUMPRS.HEX_OCT ? /^(&h|0x|&o?(?=[0-7]))/i.exec(text.slice(at)) : null;
  if (radix) {
    const hex = /[hx]/i.test(radix[0]), body = (hex ? /^[0-9a-f]+/i : /^[0-7]+/).exec(text.slice(at + radix[0].length));
    if (!body) return null;
    at += radix[0].length + body[0].length;
    const digits = [...body[0].replace(/^0+(?=.)/, '')].map(digit => parseInt(digit, 16));
    if (digits.length > room) return null;
    white(NUMPRS.TRAILING_WHITE);
    if (allowed & NUMPRS.USE_ALL && at < text.length) return null;
    return { digits: digits[0] === 0 ? [] : digits, found: found | NUMPRS.HEX_OCT, used: at, baseShift: hex ? 4 : 3, power: 0 };
  }
  let all = '', power = 0, any = false;
  for (;;) {
    const ch = text[at] ?? '';
    if (/^\d$/.test(ch)) {
      any = true;
      all += ch;
      at++;
      if (found & NUMPRS.DECIMAL) power--;
    } else if (!(found & NUMPRS.DECIMAL) && any && allowed & NUMPRS.THOUSANDS && text.startsWith(preset.thousandsSep, at) && /^\d/.test(text.slice(at + preset.thousandsSep.length))) {
      found |= NUMPRS.THOUSANDS;
      at += preset.thousandsSep.length;
    } else if (!take(NUMPRS.DECIMAL, preset.decimalSep)) break;
  }
  if (!any) return null;
  const exponent = allowed & NUMPRS.EXPONENT ? /^[ed]([+-]?\d+)/i.exec(text.slice(at)) : null;
  if (exponent) {
    found |= NUMPRS.EXPONENT;
    at += exponent[0].length;
    power += Number(exponent[1]);
  }
  white(NUMPRS.TRAILING_WHITE);
  for (let more = true; more;) {
    more = false;
    if (!(found & (NUMPRS.LEADING_PLUS | NUMPRS.LEADING_MINUS | NUMPRS.PARENS | NUMPRS.TRAILING_PLUS | NUMPRS.TRAILING_MINUS))) more = take(NUMPRS.TRAILING_MINUS, '-') || take(NUMPRS.TRAILING_PLUS, '+');
    more = take(NUMPRS.CURRENCY, currency) || more;
    if (more) white(NUMPRS.TRAILING_WHITE);
  }
  if (found & NUMPRS.PARENS) {
    if (text[at] !== ')') return null;
    at++;
    white(NUMPRS.TRAILING_WHITE);
  }
  if (found & (NUMPRS.LEADING_MINUS | NUMPRS.TRAILING_MINUS | NUMPRS.PARENS)) found |= NUMPRS.NEG;
  if (allowed & NUMPRS.USE_ALL && at < text.length) return null;
  let digits = all.replace(/^0+/, '');
  if (digits.length > room) { // round off what finds no place
    const dropped = digits.length - room, kept = (BigInt(digits) + powerOfTen(dropped) / 2n) / powerOfTen(dropped);
    if (/[1-9]/.test(digits.slice(room))) found |= NUMPRS.INEXACT;
    digits = String(kept);
    power += dropped;
  }
  const short = digits.replace(/0+$/, '');
  return { digits: [...short].map(Number), found, used: at, baseShift: 0, power: short ? power + digits.length - short.length : 0 };
}

export function registerParseNumber(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu, arg = (i: number) => emu.readArg(i);

  oleaut32.register('VarParseNumFromStr', 5, () => { // (text, locale, flags, NUMPARSE, digits)
    const about = arg(3);
    if (!arg(0) || !about) return E_INVALIDARG;
    const parsed = parseNumber(memory.readUTF16String(arg(0)), memory.readU32(about + NP_ALLOWED), memory.readU32(about + NP_DIGITS), localePreset(emu, arg(1)));
    if (!parsed) return DISP_E_TYPEMISMATCH;
    parsed.digits.forEach((digit, i) => memory.writeU8(arg(4) + i, digit));
    for (const [offset, value] of [[NP_DIGITS, parsed.digits.length], [NP_FOUND, parsed.found], [NP_USED, parsed.used], [NP_BASE_SHIFT, parsed.baseShift], [NP_POWER, parsed.power]]) memory.writeU32(about + offset, value >>> 0);
    return S_OK;
  });

  oleaut32.register('VarNumFromParseNum', 4, () => { // (NUMPARSE, digits, allowed types as bits, result)
    const about = arg(0), wanted = arg(2), result = arg(3), count = memory.readU32(about + NP_DIGITS);
    const shift = memory.readU32(about + NP_BASE_SHIFT), negative = memory.readU32(about + NP_FOUND) & NUMPRS.NEG, power = memory.readI32(about + NP_POWER);
    const base = shift ? 1n << BigInt(shift) : 10n, allowed = (type: number) => (wanted & 1 << type) !== 0;
    let whole = 0n;
    for (let i = 0; i < count; i++) whole = whole * base + BigInt(memory.readU8(arg(1) + i));
    if (negative) whole = -whole;
    memory.fill(result, SIZEOF_VARIANT, 0);
    const store = (type: number, value: number): number => {
      const status = writeNumber(emu, type, result + VARIANT_DATA, value);
      if (status === S_OK) memory.writeU16(result, type);
      return status;
    };
    if (shift) { // bits as they are: &HFFFF is an Integer, below zero
      for (const [type, low, high] of INTEGERS) {
        const bits = high - low;
        if (allowed(type) && whole <= bits) return store(type, Number(low < 0n && whole > high ? whole - bits - 1n : whole));
      }
    }
    const digits = power > 0 && power <= 400 ? whole * powerOfTen(power) : whole, exact: Decimal = { digits, scale: Math.max(-power, 0) };
    if (power >= 0 && power <= 400) {
      const fitting = INTEGERS.find(([type, low, high]) => allowed(type) && digits >= low && digits <= high);
      if (fitting) return store(fitting[0], Number(digits));
    }
    const storeDecimal = (): number => {
      const status = writeDecimal(emu, result, exact);
      if (status === S_OK) memory.writeU16(result, VT.DECIMAL);
      return status;
    };
    if (allowed(VT.CY) && exact.scale <= CURRENCY_DIGITS && count <= SAFE_DIGITS + 4 && !allowed(VT.R8)) return store(VT.CY, Number(decimalText(exact)));
    if (allowed(VT.DECIMAL) && count > SAFE_DIGITS && exact.scale <= MAX_DECIMAL_DIGITS && storeDecimal() === S_OK) return S_OK;
    const value = Number(`${whole}e${power}`);
    if (allowed(VT.R8)) return Number.isFinite(value) ? store(VT.R8, value) : DISP_E_OVERFLOW;
    if (allowed(VT.R4)) return store(VT.R4, value);
    if (allowed(VT.CY)) return store(VT.CY, value);
    if (allowed(VT.DECIMAL)) return storeDecimal();
    const widest = INTEGERS.filter(([type]) => allowed(type)).pop(); // a fraction is rounded when only integers will do
    return widest ? store(widest[0], value) : DISP_E_OVERFLOW;
  });

  // --- UDATE: a SYSTEMTIME and the day of the year ---

  const fromUdate = (result: number) => (): number => { // (UDATE, [locale,] flags, date)
    const [year, month, , day, hour, minute, second] = Array.from({ length: 8 }, (_, i) => memory.readU16(arg(0) + i * 2));
    const ms = Date.UTC(year < 100 ? year + (year < 30 ? 2000 : 1900) : year, month - 1, day, hour, minute, second);
    return month < 1 || month > 12 || day > 31 || hour > 23 || minute > 59 || second > 59 ? E_INVALIDARG : writeNumber(emu, VT.DATE, arg(result), msToOleDate(ms));
  };
  oleaut32.register('VarDateFromUdate', 3, fromUdate(2));
  oleaut32.register('VarDateFromUdateEx', 4, fromUdate(3));
  oleaut32.register('VarUdateFromDate', 4, () => { // (date as two words, flags, UDATE)
    const words = new DataView(new ArrayBuffer(8));
    words.setUint32(0, arg(0), true);
    words.setUint32(4, arg(1), true);
    const date = words.getFloat64(0, true), result = arg(3);
    if (!(date > -657435 && date < 2958466)) return E_INVALIDARG; // the years 100 to 9999
    const { year, month, dow, day, hour, min, sec, yearDay } = dateParts(date);
    [year, month, dow, day, hour, min, sec, 0].forEach((value, i) => memory.writeU16(result + i * 2, value));
    memory.writeU16(result + UDATE_YEAR_DAY, yearDay);
    return S_OK;
  });
}
