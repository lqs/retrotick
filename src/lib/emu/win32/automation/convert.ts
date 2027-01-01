import type { Emulator } from '../../emulator';
import { localePreset } from '../kernel32/locale-info';
import type { LocalePreset } from '../../../regional-settings';
import { allocBstr, readBstr } from './bstr';
import { decimalFromNumber, decimalText, parseDecimal, readDecimal, writeDecimal } from './decimal';
import { DISP_E_OVERFLOW, DISP_E_TYPEMISMATCH, S_OK, VT } from './constants';

/** OLE dates count days from 1899-12-30 */
const DAY_MS = 86400000, UNIX_EPOCH_DAYS = 25569;
const CURRENCY_SCALE = 10000;

export const oleDateToMs = (date: number): number => {
  const day = Math.trunc(date); // before 1899 the time still counts forward from midnight
  return Math.round((day - UNIX_EPOCH_DAYS + Math.abs(date - day)) * DAY_MS);
};
export const msToOleDate = (ms: number): number => {
  const days = ms / DAY_MS + UNIX_EPOCH_DAYS, day = Math.floor(days);
  return days >= 0 ? days : day - (days - day);
};

const RANGES: Record<number, [number, number]> = {
  [VT.I1]: [-0x80, 0x7F], [VT.UI1]: [0, 0xFF], [VT.I2]: [-0x8000, 0x7FFF], [VT.UI2]: [0, 0xFFFF],
  [VT.I4]: [-0x80000000, 0x7FFFFFFF], [VT.INT]: [-0x80000000, 0x7FFFFFFF], [VT.UI4]: [0, 0xFFFFFFFF], [VT.UINT]: [0, 0xFFFFFFFF],
};

export const isNumeric = (type: number): boolean => type in RANGES || type === VT.R4 || type === VT.R8 || type === VT.CY || type === VT.DATE || type === VT.BOOL;

/** Halves go to the even neighbour */
export function roundHalfEven(value: number): number {
  const floor = Math.floor(value), rest = value - floor;
  return rest < 0.5 ? floor : rest > 0.5 ? floor + 1 : floor % 2 === 0 ? floor : floor + 1;
}

export function readNumber(emu: Emulator, type: number, at: number): number {
  const { memory } = emu;
  switch (type) {
    case VT.I1: return memory.readU8(at) << 24 >> 24;
    case VT.UI1: return memory.readU8(at);
    case VT.I2: return memory.readU16(at) << 16 >> 16;
    case VT.UI2: return memory.readU16(at);
    case VT.UI4: case VT.UINT: return memory.readU32(at) >>> 0;
    case VT.BOOL: return memory.readU16(at) ? -1 : 0;
    case VT.R4: return new DataView(memory.slice(at, 4).slice().buffer).getFloat32(0, true);
    case VT.R8: case VT.DATE: return new DataView(memory.slice(at, 8).slice().buffer).getFloat64(0, true);
    case VT.CY: return Number(new DataView(memory.slice(at, 8).slice().buffer).getBigInt64(0, true)) / CURRENCY_SCALE;
    default: return memory.readI32(at);
  }
}

export function writeNumber(emu: Emulator, type: number, at: number, value: number): number {
  const { memory } = emu, bytes = new DataView(new ArrayBuffer(8));
  const put = (size: number) => { memory.copyFrom(at, new Uint8Array(bytes.buffer, 0, size)); return S_OK; };
  if (type === VT.BOOL) { memory.writeU16(at, value ? 0xFFFF : 0); return S_OK; }
  if (type === VT.R4) {
    if (Number.isFinite(value) && !Number.isFinite(Math.fround(value))) return DISP_E_OVERFLOW;
    bytes.setFloat32(0, value, true);
    return put(4);
  }
  if (type === VT.R8 || type === VT.DATE) { bytes.setFloat64(0, value, true); return put(8); }
  if (type === VT.CY) {
    const scaled = roundHalfEven(value * CURRENCY_SCALE);
    if (!(Math.abs(scaled) < 2 ** 63)) return DISP_E_OVERFLOW;
    bytes.setBigInt64(0, BigInt(scaled), true);
    return put(8);
  }
  const range = RANGES[type], whole = roundHalfEven(value);
  if (!range) return DISP_E_TYPEMISMATCH;
  if (!(whole >= range[0] && whole <= range[1])) return DISP_E_OVERFLOW;
  if (range[1] <= 0xFF) memory.writeU8(at, whole & 0xFF);
  else if (range[1] <= 0xFFFF) memory.writeU16(at, whole & 0xFFFF);
  else memory.writeU32(at, whole >>> 0);
  return S_OK;
}

const trimZeros = (text: string) => (text.includes('.') ? text.replace(/\.?0+$/, '') : text);

/** As printf's %G does: `digits` significant ones, an exponent only when needed */
function formatNumber(value: number, digits: number): string {
  if (value === 0 || !Number.isFinite(value)) return String(value);
  const [mantissa, exponent] = value.toExponential(digits - 1).split('e'), exp = Number(exponent);
  if (exp >= -4 && exp < digits) return trimZeros(value.toFixed(digits - 1 - exp));
  return `${trimZeros(mantissa)}E${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
}

function formatDate(date: number, preset: LocalePreset): string {
  const at = new Date(oleDateToMs(date)), two = (value: number) => String(value).padStart(2, '0');
  const hours = at.getUTCHours(), half = hours % 12 || 12;
  const parts: Record<string, string> = {
    yyyy: String(at.getUTCFullYear()), yy: two(at.getUTCFullYear() % 100), MM: two(at.getUTCMonth() + 1), M: String(at.getUTCMonth() + 1),
    dd: two(at.getUTCDate()), d: String(at.getUTCDate()), HH: two(hours), H: String(hours), hh: two(half), h: String(half),
    mm: two(at.getUTCMinutes()), m: String(at.getUTCMinutes()), ss: two(at.getUTCSeconds()), s: String(at.getUTCSeconds()), tt: hours < 12 ? preset.am : preset.pm,
  };
  const fill = (format: string) => format.replace(/y+|M+|d+|H+|h+|m+|s+|tt/g, part => parts[part] ?? parts[part.slice(0, 2)] ?? part).trim();
  const day = Math.trunc(date) ? fill(preset.shortDate) : '', time = date % 1 || !day ? fill(preset.timeFormat) : '';
  return [day, time].filter(Boolean).join(' ');
}

/** The text of a value in the form usual at a locale */
export function numberToText(emu: Emulator, type: number, value: number, locale: number): string {
  const preset = localePreset(emu, locale);
  if (type === VT.BOOL) return value ? 'True' : 'False';
  if (type === VT.DATE) return formatDate(value, preset);
  const text = type === VT.R4 ? formatNumber(value, 7) : type === VT.CY ? trimZeros(value.toFixed(4)) : type === VT.R8 ? formatNumber(value, 15) : String(value);
  return text.replace('.', preset.decimalSep);
}

function parseDate(text: string, preset: LocalePreset): number {
  const time = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])?/i.exec(text), afternoon = time?.[4]?.toLowerCase();
  const clock = time ? ((Number(time[1]) % (afternoon ? 12 : 24) + (afternoon === 'p' ? 12 : 0)) * 3600 + Number(time[2]) * 60 + Number(time[3] ?? 0)) / 86400 : 0;
  const day = text.replace(time?.[0] ?? '', '').trim();
  if (!day || /^m$/i.test(day)) return time ? clock : NaN;
  const numbers = /^(\d+)[/.\-年](\d+)[/.\-月](\d+)日?$/.exec(day.replace(/\s/g, ''))?.slice(1).map(Number);
  let ms: number;
  if (numbers) {
    const order = numbers[0] > 31 || /^y/i.test(preset.shortDate) ? [0, 1, 2] : /^d/i.test(preset.shortDate) ? [2, 1, 0] : [2, 0, 1];
    let [year, month, date] = order.map(i => numbers[i]);
    if (month > 12) [month, date] = [date, month];
    if (year < 100) year += year < 30 ? 2000 : 1900;
    ms = Date.UTC(year, month - 1, date);
    if (month < 1 || month > 12 || new Date(ms).getUTCDate() !== date) return NaN;
  } else ms = Date.parse(`${day} UTC`);
  return Math.floor(msToOleDate(ms)) + clock;
}

/** A number as people write it at a locale, in the way JavaScript reads it */
export function plainNumber(text: string, preset: LocalePreset): string {
  return text.trim().split(preset.thousandsSep).join('').replace(preset.currencySym ?? '$', '').replace(preset.decimalSep, '.')
    .replace(/^\((.*)\)$/, '-$1').replace(/d(?=[+-]?\d+$)/i, 'e');
}

/** The value a text stands for; NaN when it does not stand for one */
export function textToNumber(emu: Emulator, text: string, type: number, locale: number): number {
  const preset = localePreset(emu, locale), trimmed = text.trim();
  if (type === VT.BOOL) {
    if (/^#?true#?$/i.test(trimmed)) return -1;
    if (/^#?false#?$/i.test(trimmed)) return 0;
  }
  if (type === VT.DATE) {
    const date = parseDate(trimmed, preset);
    if (!Number.isNaN(date)) return date;
  }
  const hex = /^&h([0-9a-f]+)$/i.exec(trimmed);
  if (hex) return parseInt(hex[1], 16);
  const plain = plainNumber(trimmed, preset);
  return plain ? Number(plain) : NaN;
}

/** Store a value as another type; returns an HRESULT */
export function writeConverted(emu: Emulator, from: number, value: number | string, to: number, at: number, locale: number): number {
  if (to === VT.BSTR) {
    emu.memory.writeU32(at, allocBstr(emu, typeof value === 'string' ? value : numberToText(emu, from, value, locale)));
    return S_OK;
  }
  if (to === VT.DECIMAL) {
    const exact = typeof value === 'string' ? parseDecimal(plainNumber(value, localePreset(emu, locale))) : decimalFromNumber(value, from === VT.R4);
    return exact ? writeDecimal(emu, at, exact) : DISP_E_TYPEMISMATCH;
  }
  if (!isNumeric(to)) return DISP_E_TYPEMISMATCH;
  const number = typeof value === 'string' ? textToNumber(emu, value, to, locale) : value;
  return Number.isNaN(number) ? DISP_E_TYPEMISMATCH : writeNumber(emu, to, at, number);
}

/** Names in the VarXFromY functions, and how many arguments a value takes */
const TYPES: Record<string, { type: number; words: number }> = {
  I1: { type: VT.I1, words: 1 }, UI1: { type: VT.UI1, words: 1 }, I2: { type: VT.I2, words: 1 }, UI2: { type: VT.UI2, words: 1 },
  I4: { type: VT.I4, words: 1 }, UI4: { type: VT.UI4, words: 1 }, R4: { type: VT.R4, words: 1 }, R8: { type: VT.R8, words: 2 },
  Cy: { type: VT.CY, words: 2 }, Date: { type: VT.DATE, words: 2 }, Bool: { type: VT.BOOL, words: 1 },
};

/** Reads a value given as arguments, which may take two of them */
function valueReader(emu: Emulator): (type: number, words: number) => number {
  let scratch = 0;
  return (type, words) => {
    scratch ||= emu.allocHeap(8);
    for (let i = 0; i < words; i++) emu.memory.writeU32(scratch + i * 4, emu.readArg(i));
    return readNumber(emu, type, scratch);
  };
}

/** VarDecFromR8 and VarR8FromDec, and the others with a DECIMAL, which is passed by its address */
export function registerDecimalConversions(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), valueArgument = valueReader(emu);
  for (const [name, { type, words }] of Object.entries(TYPES)) {
    oleaut32.register(`VarDecFrom${name}`, words + 1, () => writeConverted(emu, type, valueArgument(type, words), VT.DECIMAL, emu.readArg(words), 0));
    oleaut32.register(`Var${name}FromDec`, 2, () => writeConverted(emu, VT.DECIMAL, readScalar(emu, VT.DECIMAL, emu.readArg(0))!, type, emu.readArg(1), 0));
  }
  oleaut32.register('VarDecFromStr', 4, () => // (text, locale, flags, result)
    (emu.readArg(0) ? writeConverted(emu, VT.BSTR, emu.memory.readUTF16String(emu.readArg(0)), VT.DECIMAL, emu.readArg(3), emu.readArg(1)) : DISP_E_TYPEMISMATCH));
  oleaut32.register('VarDecFromDisp', 3, () => DISP_E_TYPEMISMATCH);
}

/** VarI4FromR8 and all the others: (value, [locale, flags,] result) */
export function registerConversions(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL');
  const valueArgument = valueReader(emu);
  for (const [to, target] of Object.entries(TYPES)) {
    for (const [from, { type, words }] of Object.entries(TYPES)) {
      if (from === to) continue;
      oleaut32.register(`Var${to}From${from}`, words + 1, () => writeConverted(emu, type, valueArgument(type, words), target.type, emu.readArg(words), 0));
    }
    oleaut32.register(`Var${to}FromStr`, 4, () => { // (text, locale, flags, result)
      if (!emu.readArg(0) || !emu.readArg(3)) return DISP_E_TYPEMISMATCH;
      return writeConverted(emu, VT.BSTR, emu.memory.readUTF16String(emu.readArg(0)), target.type, emu.readArg(3), emu.readArg(1));
    });
    oleaut32.register(`Var${to}FromDisp`, 3, () => DISP_E_TYPEMISMATCH);
    oleaut32.register(`VarBstrFrom${to}`, target.words + 3, () =>
      writeConverted(emu, target.type, valueArgument(target.type, target.words), VT.BSTR, emu.readArg(target.words + 2), emu.readArg(target.words)));
  }
  oleaut32.register('VarBstrFromDisp', 4, () => DISP_E_TYPEMISMATCH);
}

/** The value in a variant that is no object or array */
export function readScalar(emu: Emulator, type: number, at: number): number | string | null {
  if (type === VT.EMPTY) return 0;
  if (type === VT.BSTR) return readBstr(emu, emu.memory.readU32(at));
  if (type === VT.DECIMAL) return Number(decimalText(readDecimal(emu, at)));
  return isNumeric(type) ? readNumber(emu, type, at) : type === VT.ERROR ? emu.memory.readI32(at) : null;
}
