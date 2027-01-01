import type { Emulator } from '../../emulator';
import { allocBstr } from './bstr';
import { DISP_E_DIVBYZERO, DISP_E_OVERFLOW, DISP_E_TYPEMISMATCH, E_INVALIDARG, S_OK, VARCMP_EQ } from './constants';
import { registerDecimalConversions } from './convert';
import {
  addDecimals, compareDecimals, decimalFromNumber, decimalText, divideDecimals, magnitude, MAX_SCALE, multiplyDecimals, negate, readDecimal, rescale, roundDecimal,
  wholePart, writeDecimal, type Decimal,
} from './decimal';
import { localePreset } from '../kernel32/locale-info';

const CURRENCY_SCALE = 4;

const UNARY: Record<string, (value: Decimal) => Decimal> = {
  Abs: ({ digits, scale }) => ({ digits: magnitude(digits), scale }),
  Neg: negate, Fix: value => wholePart(value, false), Int: value => wholePart(value, true),
};
const BINARY: Record<string, (a: Decimal, b: Decimal) => Decimal> = {
  Add: addDecimals, Sub: (a, b) => addDecimals(a, negate(b)), Mul: multiplyDecimals,
};

/** VarDecX and VarCyX: arithmetic without rounding errors */
export function registerDecimalMath(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu;
  registerDecimalConversions(emu);
  oleaut32.register('VarBstrFromDec', 4, () => { // (value, locale, flags, result)
    const text = decimalText(readDecimal(emu, emu.readArg(0))).replace('.', localePreset(emu, emu.readArg(1)).decimalSep);
    memory.writeU32(emu.readArg(3), allocBstr(emu, text));
    return S_OK;
  });

  const dec = (arg: number) => readDecimal(emu, emu.readArg(arg));
  /** A currency takes two arguments */
  const cy = (arg: number): Decimal => ({ digits: BigInt.asIntN(64, BigInt(emu.readArg(arg + 1) >>> 0) << 32n | BigInt(emu.readArg(arg) >>> 0)), scale: CURRENCY_SCALE });
  const double = (arg: number): Decimal | null => {
    const words = new DataView(new ArrayBuffer(8));
    words.setUint32(0, emu.readArg(arg), true);
    words.setUint32(4, emu.readArg(arg + 1), true);
    return decimalFromNumber(words.getFloat64(0, true));
  };
  const storeCy = (at: number, value: Decimal): number => {
    const scaled = rescale(value, CURRENCY_SCALE);
    if (BigInt.asIntN(64, scaled) !== scaled) return DISP_E_OVERFLOW;
    memory.writeU32(at, Number(scaled & 0xFFFFFFFFn));
    memory.writeU32(at + 4, Number(scaled >> 32n & 0xFFFFFFFFn));
    return S_OK;
  };
  const compared = (a: Decimal, b: Decimal | null) => (b ? VARCMP_EQ + compareDecimals(a, b) : DISP_E_TYPEMISMATCH);

  for (const [name, compute] of Object.entries(UNARY)) {
    oleaut32.register(`VarDec${name}`, 2, () => writeDecimal(emu, emu.readArg(1), compute(dec(0))));
    oleaut32.register(`VarCy${name}`, 3, () => storeCy(emu.readArg(2), compute(cy(0))));
  }
  for (const [name, compute] of Object.entries(BINARY)) {
    oleaut32.register(`VarDec${name}`, 3, () => writeDecimal(emu, emu.readArg(2), compute(dec(0), dec(1))));
    oleaut32.register(`VarCy${name}`, 5, () => storeCy(emu.readArg(4), compute(cy(0), cy(2))));
  }
  oleaut32.register('VarDecDiv', 3, () => (dec(1).digits ? writeDecimal(emu, emu.readArg(2), divideDecimals(dec(0), dec(1))) : DISP_E_DIVBYZERO));
  oleaut32.register('VarDecRound', 3, () => {
    const places = emu.readArg(1);
    return places > MAX_SCALE ? E_INVALIDARG : writeDecimal(emu, emu.readArg(2), roundDecimal(dec(0), places));
  });
  oleaut32.register('VarCyRound', 4, () => (emu.readArg(2) > MAX_SCALE ? E_INVALIDARG : storeCy(emu.readArg(3), roundDecimal(cy(0), emu.readArg(2)))));
  oleaut32.register('VarDecCmp', 2, () => compared(dec(0), dec(1)));
  oleaut32.register('VarDecCmpR8', 3, () => compared(dec(0), double(1)));
  oleaut32.register('VarCyCmp', 4, () => compared(cy(0), cy(2)));
  oleaut32.register('VarCyCmpR8', 4, () => compared(cy(0), double(2)));
  oleaut32.register('VarCyMulI4', 4, () => storeCy(emu.readArg(3), multiplyDecimals(cy(0), { digits: BigInt(emu.readArg(2) | 0), scale: 0 })));
  oleaut32.register('VarCyMulI8', 5, () => storeCy(emu.readArg(4), multiplyDecimals(cy(0), { digits: cy(2).digits, scale: 0 })));
}
