/** Exponents have at least three digits in this C runtime */
const withExponent = (mantissa: string, exponent: number): string =>
  `${mantissa}e${exponent < 0 ? '-' : '+'}${Math.abs(exponent).toString().padStart(3, '0')}`;

const MOST_DIGITS = 100;
/** Digits behind the point beyond those that JavaScript gives are zeros */
const pad = (text: string, missing: number): string => (missing > 0 ? text + '0'.repeat(missing) : text);

function fixed(value: number, precision: number): string {
  const digits = Math.min(precision, MOST_DIGITS);
  const text = value >= 1e21 ? BigInt(value).toString() + (digits ? `.${'0'.repeat(digits)}` : '') : value.toFixed(digits);
  return pad(text, precision - digits);
}

function scientific(value: number, precision: number): string {
  const digits = Math.min(precision, MOST_DIGITS), [mantissa, exponent] = value.toExponential(digits).split('e');
  return withExponent(pad(mantissa, precision - digits), Number(exponent));
}

function general(value: number, precision: number, keepZeros: boolean): string {
  const digits = Math.min(precision || 1, MOST_DIGITS), exponent = value ? Number(value.toExponential(digits - 1).split('e')[1]) : 0;
  const text = exponent < -4 || exponent >= digits ? scientific(value, digits - 1) : fixed(value, digits - 1 - exponent);
  return keepZeros ? text : text.replace(/(\.\d*?)0+(?=e|$)/, '$1').replace(/\.(?=e|$)/, '');
}

function hexadecimal(value: number, precision: number): string {
  if (!value) return `0x0.${'0'.repeat(precision < 0 ? 13 : precision)}p+0`;
  let exponent = Math.floor(Math.log2(value)), mantissa = value / 2 ** exponent;
  if (mantissa >= 2) { mantissa /= 2; exponent++; } else if (mantissa < 1) { mantissa *= 2; exponent--; }
  const digits = Math.min(precision < 0 ? 13 : precision, 13), scaled = Math.round(mantissa * 16 ** digits).toString(16).padStart(digits + 1, '0');
  return `0x${scaled.slice(0, scaled.length - digits)}${digits ? `.${scaled.slice(-digits)}` : ''}p${exponent < 0 ? '-' : '+'}${Math.abs(exponent)}`;
}

/** The absolute value of a number as printf writes it for %e, %f, %g and %a; capitals for %E, %G and %A */
export function formatFloat(value: number, kind: string, precision: number, alternate = false): string {
  const size = Math.abs(value), lower = kind.toLowerCase(), digits = precision < 0 ? 6 : precision;
  let text: string;
  if (Number.isNaN(size)) text = '1.#QNAN';
  else if (size === Infinity) text = '1.#INF';
  else text = lower === 'e' ? scientific(size, digits) : lower === 'f' ? fixed(size, digits) : lower === 'a' ? hexadecimal(size, precision) : general(size, digits, alternate);
  if (alternate && !text.includes('.')) text = text.replace(/(?=e|$)/, '.');
  return kind === lower ? text : text.toUpperCase();
}
