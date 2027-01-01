import type { Emulator } from '../../emulator';
import { DISP_E_OVERFLOW, S_OK } from './constants';

/** digits / 10^scale */
export interface Decimal { digits: bigint; scale: number }

// DECIMAL; the first word is unused, and holds the type in a variant
const DEC_SCALE = 2, DEC_SIGN = 3, DEC_HIGH = 4, DEC_LOW = 8, DEC_MIDDLE = 12, NEGATIVE = 0x80;
export const MAX_SCALE = 28;
const LIMIT = 1n << 96n;
/** Exponents that no DECIMAL comes near */
const HUGE_EXPONENT = 400;
const R4_DIGITS = 7, R8_DIGITS = 15;

export const powerOfTen = (power: number): bigint => 10n ** BigInt(power);
export const magnitude = (value: bigint): bigint => (value < 0n ? -value : value);

/** Halves go to the even neighbour */
export function divideRounded(value: bigint, by: bigint): bigint {
  const quotient = value / by, twice = 2n * magnitude(value % by), whole = magnitude(by);
  if (twice < whole || (twice === whole && quotient % 2n === 0n)) return quotient;
  return quotient + (value < 0n === by < 0n ? 1n : -1n);
}

/** With so many digits after the point; more only add zeros */
export const rescale = ({ digits, scale }: Decimal, wanted: number): bigint =>
  (wanted >= scale ? digits * powerOfTen(wanted - scale) : divideRounded(digits, powerOfTen(scale - wanted)));

/** Without the zeros at the end */
export function shorten({ digits, scale }: Decimal): Decimal {
  while (scale > 0 && digits % 10n === 0n) { digits /= 10n; scale--; }
  return { digits, scale };
}

/** Reads what JavaScript writes: 12.5, -3e-7 */
export function parseDecimal(text: string): Decimal | null {
  const match = /^([+-]?)(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(text.trim());
  if (!match || !(match[2] || match[3])) return null;
  const digits = BigInt(match[2] + match[3]) * (match[1] === '-' ? -1n : 1n), exponent = Number(match[4] ?? 0);
  if (Math.abs(exponent) > HUGE_EXPONENT) return exponent < 0 || !digits ? { digits: 0n, scale: 0 } : null;
  const scale = match[3].length - exponent;
  return scale < 0 ? { digits: digits * powerOfTen(-scale), scale: 0 } : { digits, scale };
}

/** Binary numbers count with the digits that they hold for sure */
export function decimalFromNumber(value: number, single = false): Decimal | null {
  const exact = Number.isInteger(value) && Math.abs(value) < 2 ** 53 ? String(value) : value.toPrecision(single ? R4_DIGITS : R8_DIGITS);
  const decimal = parseDecimal(exact);
  return decimal && shorten(decimal);
}

export function decimalText(value: Decimal): string {
  const { digits, scale } = shorten(value), text = String(magnitude(digits)).padStart(scale + 1, '0');
  return (digits < 0n ? '-' : '') + text.slice(0, text.length - scale) + (scale ? `.${text.slice(-scale)}` : '');
}

export function readDecimal(emu: Emulator, at: number): Decimal {
  const { memory } = emu, word = (offset: number) => BigInt(memory.readU32(at + offset) >>> 0);
  const digits = word(DEC_HIGH) << 64n | word(DEC_MIDDLE) << 32n | word(DEC_LOW);
  return { digits: memory.readU8(at + DEC_SIGN) & NEGATIVE ? -digits : digits, scale: memory.readU8(at + DEC_SCALE) };
}

/** Digits that find no room at the end are rounded off */
export function writeDecimal(emu: Emulator, at: number, value: Decimal): number {
  const { memory } = emu;
  let scale = Math.min(value.scale, MAX_SCALE), digits = rescale(value, scale);
  while (magnitude(digits) >= LIMIT) {
    if (!scale) return DISP_E_OVERFLOW;
    digits = rescale(value, --scale);
  }
  const whole = magnitude(digits), word = (shift: bigint) => Number(whole >> shift & 0xFFFFFFFFn);
  memory.writeU8(at + DEC_SCALE, scale);
  memory.writeU8(at + DEC_SIGN, digits < 0n ? NEGATIVE : 0);
  memory.writeU32(at + DEC_HIGH, word(64n));
  memory.writeU32(at + DEC_MIDDLE, word(32n));
  memory.writeU32(at + DEC_LOW, word(0n));
  return S_OK;
}

const align = (a: Decimal, b: Decimal) => {
  const scale = Math.max(a.scale, b.scale);
  return { scale, left: rescale(a, scale), right: rescale(b, scale) };
};
export const addDecimals = (a: Decimal, b: Decimal): Decimal => { const { scale, left, right } = align(a, b); return { digits: left + right, scale }; };
export const negate = ({ digits, scale }: Decimal): Decimal => ({ digits: -digits, scale });
export const multiplyDecimals = (a: Decimal, b: Decimal): Decimal => ({ digits: a.digits * b.digits, scale: a.scale + b.scale });
/** The divisor must not be zero */
export const divideDecimals = (a: Decimal, b: Decimal): Decimal =>
  shorten({ digits: divideRounded(a.digits * powerOfTen(MAX_SCALE + b.scale), b.digits), scale: MAX_SCALE + a.scale });
export const compareDecimals = (a: Decimal, b: Decimal): number => { const { left, right } = align(a, b); return left < right ? -1 : left > right ? 1 : 0; };

/** Cut towards zero, or down */
export function wholePart({ digits, scale }: Decimal, down: boolean): Decimal {
  const unit = powerOfTen(scale), cut = digits / unit;
  return { digits: down && digits < 0n && digits % unit ? cut - 1n : cut, scale: 0 };
}
export const roundDecimal = (value: Decimal, places: number): Decimal =>
  (places >= value.scale ? value : { digits: rescale(value, places), scale: places });
