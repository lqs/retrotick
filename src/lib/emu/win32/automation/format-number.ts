import type { LocalePreset } from '../../../regional-settings';
import { magnitude, powerOfTen, type Decimal } from './decimal';

/** A piece of a format: characters to copy, or one with a meaning */
export interface Piece { text: string; literal: boolean }

/** Cut a format at the semicolons outside quotes, and take quotes and backslashes away */
export function splitFormat(format: string): Piece[][] {
  const sections: Piece[][] = [[]];
  for (let i = 0; i < format.length; i++) {
    const ch = format[i], section = sections[sections.length - 1];
    if (ch === '"') {
      const end = format.indexOf('"', i + 1), stop = end < 0 ? format.length : end;
      section.push({ text: format.slice(i + 1, stop), literal: true });
      i = stop;
    } else if (ch === '\\' && i + 1 < format.length) section.push({ text: format[++i], literal: true });
    else if (ch === ';') sections.push([]);
    else section.push({ text: ch, literal: false });
  }
  return sections;
}

/** Halves away from zero, as people round */
const roundUp = (digits: bigint, drop: number): bigint => (drop <= 0 ? digits * powerOfTen(-drop) : (digits + powerOfTen(drop) / 2n) / powerOfTen(drop));

const isDigit = ({ text, literal }: Piece): boolean => !literal && (text === '0' || text === '#');

/** Put the digits in the places for them: the first place takes all that have none of their own */
function fillWhole(pieces: Piece[], whole: string, grouped: string | null): string {
  const places = pieces.filter(isDigit).length, firstZero = pieces.filter(isDigit).findIndex(({ text }) => text === '0');
  const digits = whole.padStart(firstZero < 0 ? 0 : places - firstZero, '0');
  const at = (right: number): string => (right >= digits.length ? '' : digits[digits.length - 1 - right] + (grouped && right && right % 3 === 0 ? grouped : ''));
  let out = '', left = places;
  for (const piece of pieces) {
    if (!isDigit(piece)) { out += piece.text; continue; }
    left--;
    const first = left === places - 1 ? Math.max(digits.length - 1, left) : left;
    for (let right = first; right >= left; right--) out += at(right);
  }
  return places ? out : out + digits;
}

function fillFraction(pieces: Piece[], fraction: string): string {
  const places = pieces.filter(isDigit), needed = places.map(({ text }) => text).lastIndexOf('0') + 1;
  const digits = fraction.replace(/0+$/, '').padEnd(needed, '0');
  let next = 0;
  return pieces.map(piece => (isDigit(piece) ? digits[next++] ?? '' : piece.text)).join('');
}

/** A number in one section of a format such as #,##0.00 or 0.0E+00; the sign is left to the caller, who hears whether anything but zero shows */
export function fillNumber(section: Piece[], value: Decimal, preset: LocalePreset): { text: string; zero: boolean } {
  const pieces: Piece[] = [], exponent = { after: -1, sign: '', digits: 0 };
  let { scale } = value, grouped = false, seen = false;
  for (let i = 0; i < section.length; i++) {
    const piece = section[i];
    if (!piece.literal) {
      if (piece.text === '%') { scale -= 2; pieces.push({ text: '%', literal: true }); continue; }
      if (piece.text === ',') {
        let next = i;
        while (section[next] && !section[next].literal && section[next].text === ',') next++;
        const more = section.slice(next).some(isDigit), atPoint = !section[next] || (!section[next].literal && section[next].text === '.');
        if (seen && (atPoint || !more)) scale += 3; // thousands are left away
        else grouped = grouped || seen;
        continue;
      }
      const sign = section[i + 1];
      if (/^e$/i.test(piece.text) && sign && !sign.literal && /^[+-]$/.test(sign.text)) {
        exponent.after = pieces.length;
        exponent.sign = piece.text + sign.text;
        for (i += 2; i < section.length && isDigit(section[i]); i++) exponent.digits++;
        i--;
        continue;
      }
      if (isDigit(piece)) seen = true;
    }
    pieces.push(piece);
  }
  const point = pieces.findIndex(({ text, literal }) => !literal && text === '.'), isPoint = point >= 0;
  const before = pieces.slice(0, isPoint ? point : pieces.length), after = isPoint ? pieces.slice(point + 1) : [];
  const decimals = after.filter(isDigit).length, wholePlaces = before.filter(isDigit).length;
  let digits = magnitude(value.digits), power = 0;
  if (exponent.after >= 0 && digits) {
    const wanted = Math.max(wholePlaces, 1) + decimals, length = String(digits).length;
    let rounded = roundUp(digits, length - wanted);
    power = length - scale - Math.max(wholePlaces, 1);
    if (String(rounded).length > wanted) { rounded /= 10n; power++; }
    digits = rounded;
  } else digits = roundUp(digits, scale - decimals);
  const all = String(digits).padStart(decimals + 1, '0');
  const whole = all.slice(0, all.length - decimals).replace(/^0+/, ''), fraction = decimals ? all.slice(-decimals) : '';
  const exponentText = exponent.after < 0 ? '' : exponent.sign[0] + (power < 0 ? '-' : exponent.sign[1] === '+' ? '+' : '') + String(Math.abs(power)).padStart(exponent.digits, '0');
  /** The exponent stands where the format has it, among the pieces before or after the point */
  const withExponent = (part: Piece[], start: number): [Piece[], Piece[]] => {
    const cut = exponent.after - start;
    return exponentText && cut >= 0 && cut <= part.length ? [part.slice(0, cut), [{ text: exponentText, literal: true }, ...part.slice(cut)]] : [part, []];
  };
  const join = (rest: Piece[]) => rest.map(({ text }) => text).join('');
  const separator = grouped ? preset.thousandsSep : null;
  if (!isPoint) {
    const [main, rest] = withExponent(before, 0);
    return { text: fillWhole(main, whole, separator) + join(rest), zero: !digits };
  }
  const [main, rest] = withExponent(after, point + 1);
  return { text: fillWhole(before, whole, separator) + preset.decimalSep + fillFraction(main, fraction) + join(rest), zero: !digits };
}
