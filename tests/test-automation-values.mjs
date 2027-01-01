/**
 * Values of OLE Automation through the real handlers: arithmetic of variants, DECIMAL and currency,
 * number, date and text formats, reading numbers from text, names of days and months, safe arrays.
 *
 * Run: timeout 20 npx tsx tests/test-automation-values.mjs
 */
import { Emulator } from '../src/lib/emu/emulator.ts';
import { registerOleaut32 } from '../src/lib/emu/win32/oleaut32.ts';
import { readBstr, allocBstr } from '../src/lib/emu/win32/automation/bstr.ts';
import { decimalText, parseDecimal, readDecimal, writeDecimal } from '../src/lib/emu/win32/automation/decimal.ts';
import { VT } from '../src/lib/emu/win32/automation/constants.ts';

let passed = 0, failed = 0;
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a === b) passed++;
  else { failed++; console.error(`  FAIL: ${msg}: expected ${b}, got ${a}`); }
}
const emu = new Emulator();
emu.peInfo = { resources: null };
emu.configuredLcid = 0x0409;
emu.cpu = { reg: new Int32Array(8) };
let heap = 0x200000;
emu.allocHeap = size => { const p = heap; heap += (size + 15) & ~15; return p; };
registerOleaut32(emu);
const mem = emu.memory;
function call(name, ...args) {
  const def = emu.apiDefs.get(`OLEAUT32.DLL:${name}`);
  if (!def) throw new Error(`${name} is not registered`);
  eq(def.stackBytes, args.length * 4, `${name} argument bytes`);
  args.forEach((v, i) => mem.writeU32(0x80004 + i * 4, v >>> 0));
  emu.cpu.reg[4] = 0x80000;
  return def.handler(emu) >>> 0;
}
const words = value => [...new Uint32Array(new Float64Array([value]).buffer)];
const cyWords = value => { const n = BigInt(Math.round(value * 10000)); return [Number(n & 0xFFFFFFFFn), Number(n >> 32n & 0xFFFFFFFFn)]; };
function variant(type, value) {
  const at = emu.allocHeap(16);
  if (type === VT.DECIMAL) writeDecimal(emu, at, parseDecimal(value));
  else if (type === VT.R8 || type === VT.DATE) words(value).forEach((w, i) => mem.writeU32(at + 8 + i * 4, w));
  else if (type === VT.CY) cyWords(value).forEach((w, i) => mem.writeU32(at + 8 + i * 4, w));
  else if (type === VT.BSTR) mem.writeU32(at + 8, allocBstr(emu, value));
  else mem.writeU32(at + 8, (value ?? 0) >>> 0);
  mem.writeU16(at, type);
  return at;
}
function read(at) {
  const type = mem.readU16(at), view = () => new DataView(mem.slice(at + 8, 8).slice().buffer);
  const value = type === VT.BSTR ? readBstr(emu, mem.readU32(at + 8)) : type === VT.DECIMAL ? decimalText(readDecimal(emu, at))
    : type === VT.R8 || type === VT.DATE ? view().getFloat64(0, true) : type === VT.CY ? Number(view().getBigInt64(0, true)) / 10000
      : type === VT.I2 || type === VT.BOOL ? view().getInt16(0, true) : type === VT.NULL ? null : view().getInt32(0, true);
  return [type, value];
}
const on = (name, ...args) => { const out = emu.allocHeap(16); eq(call(name, ...args, out), 0, `${name} status`); return read(out); };
const I2 = v => variant(VT.I2, v), I4 = v => variant(VT.I4, v), R8 = v => variant(VT.R8, v), S = v => variant(VT.BSTR, v), D = v => variant(VT.DECIMAL, v);
const NUL = () => variant(VT.NULL), B = v => variant(VT.BOOL, v ? 0xFFFF : 0);

// Arithmetic
eq(on('VarAdd', I2(30000), I2(30000)), [VT.I4, 60000], 'Integer grows to Long');
eq(on('VarAdd', D('0.1'), I4(2)), [VT.DECIMAL, '2.1'], 'decimal sum');
eq(on('VarMul', D('1234567890123456789.01'), D('3')), [VT.DECIMAL, '3703703670370370367.03'], 'exact product');
eq(on('VarDiv', D('1'), D('3')), [VT.DECIMAL, '0.3333333333333333333333333333'], 'decimal quotient');
eq(call('VarDiv', I2(1), I2(0), emu.allocHeap(16)), 0x80020012, 'division by zero');
eq(on('VarPow', I2(2), I2(10)), [VT.R8, 1024], 'power');
eq(on('VarEqv', B(true), B(false)), [VT.BOOL, 0], 'Eqv');
eq(on('VarImp', B(false), NUL()), [VT.BOOL, -1], 'False Imp Null');
eq(on('VarAnd', B(true), NUL()), [VT.NULL, null], 'True And Null');
eq(on('VarCat', S('a'), I2(5)), [VT.BSTR, 'a5'], 'text and number');
eq(on('VarCat', NUL(), S('x')), [VT.BSTR, 'x'], 'Null and text');
eq(on('VarFix', R8(-1.5)), [VT.R8, -1], 'Fix');
eq(on('VarInt', R8(-1.5)), [VT.R8, -2], 'Int');
eq(on('VarInt', D('-1.5')), [VT.DECIMAL, '-2'], 'Int of a decimal');
eq(on('VarAbs', I2(-32768)), [VT.I4, 32768], 'Abs');
eq(on('VarRound', R8(2.5), 0), [VT.R8, 2], 'halves to even');
eq(on('VarRound', D('1.255'), 2), [VT.DECIMAL, '1.26'], 'Round of a decimal');
eq([call('VarCmp', I2(5), S('5'), 0, 0), call('VarCmp', D('1.10'), D('1.1'), 0, 0), call('VarCmp', NUL(), I2(1), 0, 0)], [0, 1, 3], 'VarCmp');
const text = value => allocBstr(emu, value);
eq([call('VarBstrCmp', text('abc'), text('ABC'), 0, 0x30001), call('VarBstrCmp', text('a'), text('b'), 0, 0), call('VarBstrCmp', 0, text(''), 0, 0)], [1, 0, 1], 'VarBstrCmp');
const out = emu.allocHeap(16);
call('VarBstrCat', text('ab'), text('cd'), out);
eq(readBstr(emu, mem.readU32(out)), 'abcd', 'VarBstrCat');
call('VarCyMulI4', ...cyWords(1.25), -3, out);
eq(Number(new DataView(mem.slice(out, 8).slice().buffer).getBigInt64(0, true)), -37500, 'currency product');

// Conversions with DECIMAL
const convert = (from, type) => { const to = emu.allocHeap(16); eq(call('VariantChangeTypeEx', to, from, 0x409, 0, type), 0, 'conversion'); return read(to); };
eq(convert(S('12,345.678'), VT.DECIMAL), [VT.DECIMAL, '12345.678'], 'text to decimal');
eq(convert(D('0.0000000000000000000000000001'), VT.BSTR), [VT.BSTR, '0.0000000000000000000000000001'], 'decimal to text');
eq(convert(D('2.5'), VT.I2), [VT.I2, 2], 'decimal to Integer');
eq(convert(D('-7.25'), VT.DECIMAL), [VT.DECIMAL, '-7.25'], 'copy of a decimal');

// Formats
const format = (value, picture, day = 0, week = 0) => { eq(call('VarFormat', value, picture ? text(picture) : 0, day, week, 0, out), 0, `format ${picture}`); const at = mem.readU32(out); return at ? readBstr(emu, at) : ''; };
const date = (...parts) => variant(VT.DATE, Date.UTC(...parts) / 86400000 + 25569);
for (const [value, picture, expected] of [
  [R8(1234567.891), '#,##0.00', '1,234,567.89'], [R8(-1234.5), '#,##0.00;(#,##0.00)', '(1,234.50)'], [I2(0), '0;-0;zero', 'zero'], [NUL(), '0;;;none', 'none'],
  [R8(0.256), '0.0%', '25.6%'], [R8(12345.6), '0.00E+00', '1.23E+04'], [R8(0.00012), '0.0E-0', '1.2E-4'], [I2(5), '000', '005'], [R8(0.5), '#.##', '.5'],
  [R8(5), '0.##', '5.'], [I4(1234567), '#,##0,', '1,235'], [I4(5551234), '000-0000', '555-1234'], [R8(2.345), '0.00', '2.35'], [R8(-0.001), '0.00', '0.00'],
  [I2(7), '"no. "0\\!', 'no. 7!'], [R8(9.999), '0.00', '10.00'], [R8(9996), '0.00E+00', '1.00E+04'], [R8(1234.5), 'Currency', '$1,234.50'],
  [R8(-1234.5), 'currency', '($1,234.50)'], [R8(1234.5), 'Standard', '1,234.50'], [R8(1234.5), 'Fixed', '1234.50'], [I2(3), 'Yes/No', 'Yes'], [R8(1.5), 'General Number', '1.5'],
  [S('12.3'), '0.00', '12.30'], [S('abc'), '0.00', 'abc'], [S('hello'), '>', 'HELLO'], [S('ab'), '@@@@', '  ab'], [S('ab'), '!@@@@', 'ab  '], [S('5551234'), '@@@-@@@@', '555-1234'],
  [date(2024, 1, 5, 15, 4, 9), 'yyyy-mm-dd hh:mm:ss', '2024-02-05 15:04:09'], [date(2024, 1, 5, 15, 4, 9), 'h:nn AM/PM', '3:04 PM'], [date(2024, 1, 5, 9, 4, 9), 'h:nn a/p', '9:04 a'],
  [date(2024, 1, 5), 'dddd, mmmm d, yyyy', 'Monday, February 5, 2024'], [date(2024, 1, 5), 'ddd mmm yy', 'Mon Feb 24'], [date(2024, 1, 5), 'y q w', '36 1 2'],
  [date(2024, 1, 5, 15, 4, 9), 'Short Time', '15:04'], [date(2024, 1, 5, 15, 4, 9), 'Medium Date', '05-Feb-24'], [S('2024-02-05'), 'm/d/yyyy', '2/5/2024'], [B(true), '', 'True'],
]) eq(format(value, picture), expected, `Format ${picture}`);
eq([format(date(2024, 0, 1), 'ww'), format(date(2024, 11, 31), 'ww'), format(date(2023, 0, 1), 'ww', 2, 2)], ['1', '53', '52'], 'week of the year');
const formatted = (name, ...args) => { eq(call(name, ...args, out), 0, name); return readBstr(emu, mem.readU32(out)); };
eq(formatted('VarFormatNumber', R8(-1234.567), 1, -2, -1, -2, 0), '(1,234.6)', 'FormatNumber');
eq(formatted('VarFormatNumber', R8(0.5), 2, 0, -2, 0, 0), '.50', 'no leading zero');
eq(formatted('VarFormatPercent', R8(0.1234), 1, -2, -2, -2, 0), '12.3%', 'FormatPercent');
eq(formatted('VarFormatCurrency', R8(1234.5), -1, -2, -2, -2, 0), '$1,234.50', 'FormatCurrency');
eq(formatted('VarFormatDateTime', date(2024, 1, 5), 2, 0), '2/5/2024', 'FormatDateTime');
eq([formatted('VarWeekdayName', 1, 0, 2, 0), formatted('VarWeekdayName', 1, 1, 0, 0), formatted('VarMonthName', 12, 1, 0)], ['Monday', 'Sun', 'Dec'], 'names');
const tokens = emu.allocHeap(256);
eq(call('VarTokenizeFormatString', text('0.0'), tokens, 4, 0, 0, 0, out), 0x80028016, 'buffer too small');
eq(call('VarTokenizeFormatString', text('0.0'), tokens, 256, 0, 0, 0, out), 0, 'tokens');
call('VarFormatFromTokens', R8(2), 0, tokens, 0, out, 0x409);
eq(readBstr(emu, mem.readU32(out)), '2.0', 'format from tokens');

// Numbers from text
const ALL = ~0 >>> 0;
function parse(string, types, flags = 0x1FFF) {
  const about = emu.allocHeap(24), digits = emu.allocHeap(64);
  mem.writeU32(about, 30); mem.writeU32(about + 4, flags);
  const status = call('VarParseNumFromStr', text(string), 0x409, 0, about, digits);
  return status ? status : on('VarNumFromParseNum', about, digits, types);
}
eq(parse(' -1,234.50 ', 1 << VT.R8), [VT.R8, -1234.5], 'number with everything');
eq(parse('(12)', 1 << VT.I2 | 1 << VT.R8), [VT.I2, -12], 'parentheses');
eq(parse('&HFFFF', 1 << VT.I2 | 1 << VT.I4), [VT.I2, -1], 'hexadecimal');
eq(parse('1e3', 1 << VT.I2 | 1 << VT.R8), [VT.I2, 1000], 'exponent');
eq(parse('12x', ALL), 0x80020005, 'rest that is no number');
eq(parse('1.5', 1 << VT.I4), [VT.I4, 2], 'only integers allowed');

// Dates as parts
const udate = emu.allocHeap(18);
call('VarUdateFromDate', ...words(45657.5), 0, udate);
eq(Array.from({ length: 9 }, (_, i) => mem.readU16(udate + i * 2)), [2024, 12, 2, 31, 12, 0, 0, 0, 366], 'UDATE');
call('VarDateFromUdate', udate, 0, out);
eq(new DataView(mem.slice(out, 8).slice().buffer).getFloat64(0, true), 45657.5, 'and back');

// Safe arrays
const array = call('SafeArrayCreateVector', VT.I4, 1, 3);
eq([call('SafeArrayGetVartype', array, out), mem.readU16(out)], [0, VT.I4], 'type of the elements');
call('SafeArrayCopy', array, out);
const copy = mem.readU32(out);
mem.writeU32(mem.readU32(array + 12) + 4, 77);
eq([call('SafeArrayCopyData', array, copy), mem.readU32(mem.readU32(copy + 12) + 4), mem.readU32(copy - 4)], [0, 77, VT.I4], 'copied data and type');
eq(call('SafeArrayGetIID', array, out), 0x80070057, 'no interface');

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
