import type { Emulator } from '../../emulator';
import { allocBstr, readBstr } from './bstr';
import {
  DISP_E_DIVBYZERO, DISP_E_OVERFLOW, DISP_E_TYPEMISMATCH, E_INVALIDARG, S_OK, SIZEOF_VARIANT, VARCMP_EQ, VARCMP_GT, VARCMP_LT, VARCMP_NULL, VARIANT_DATA, VT,
} from './constants';
import { numberToText, readScalar, roundHalfEven, textToNumber, writeNumber } from './convert';
import {
  addDecimals, compareDecimals, decimalFromNumber, decimalText, divideDecimals, MAX_SCALE, multiplyDecimals, negate, readDecimal, roundDecimal, wholePart,
  writeDecimal, type Decimal,
} from './decimal';
import { variantData } from './variant';

const NORM_IGNORECASE = 1;
const TRUE = -1, FALSE = 0;

interface Operand { type: number; value: number | null; text?: string; exact?: Decimal }

const EXACT: Record<string, (a: Decimal, b: Decimal) => Decimal> = {
  VarAdd: addDecimals, VarSub: (a, b) => addDecimals(a, negate(b)), VarMul: multiplyDecimals, VarDiv: divideDecimals,
};
/** What Null leads to when the other operand alone decides: False And Null is False */
const WITH_NULL: Record<string, (left: number | null, right: number | null) => number | null> = {
  VarAnd: (left, right) => (left === FALSE || right === FALSE ? FALSE : null),
  VarOr: (left, right) => (left === TRUE || right === TRUE ? TRUE : null),
  VarImp: (left, right) => (left === FALSE || right === TRUE ? TRUE : null),
};

/** Arithmetic and comparison of variants */
export function registerVariantMath(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu;

  /** Type and value; numbers written as text count as numbers, and null stands for Null */
  const operand = (variant: number): Operand => {
    const { type, at } = variantData(emu, variant), value = readScalar(emu, type, at);
    if (typeof value === 'string') return { type, value: textToNumber(emu, value, VT.R8, 0), text: value };
    return type === VT.DECIMAL ? { type, value, exact: readDecimal(emu, at) } : { type, value };
  };
  const isMissing = ({ value }: Operand): boolean => value === null || Number.isNaN(value);
  const exactOf = ({ exact, value }: Operand): Decimal | null => exact ?? decimalFromNumber(value!);

  const storeNull = (result: number): number => {
    memory.fill(result, SIZEOF_VARIANT, 0);
    memory.writeU16(result, VT.NULL);
    return S_OK;
  };
  const storeText = (result: number, text: string): number => {
    memory.fill(result, SIZEOF_VARIANT, 0);
    memory.writeU16(result, VT.BSTR);
    memory.writeU32(result + VARIANT_DATA, allocBstr(emu, text));
    return S_OK;
  };
  const storeExact = (result: number, value: Decimal): number => {
    memory.fill(result, SIZEOF_VARIANT, 0);
    const status = writeDecimal(emu, result, value);
    memory.writeU16(result, status === S_OK ? VT.DECIMAL : VT.EMPTY);
    return status;
  };
  /** Small results stay small; those too big for an integer become a double */
  const store = (result: number, type: number, value: number): number => {
    memory.fill(result, SIZEOF_VARIANT, 0);
    let stored = type;
    if (stored === VT.I2 && writeNumber(emu, stored, result + VARIANT_DATA, value) !== S_OK) stored = VT.I4;
    if (writeNumber(emu, stored, result + VARIANT_DATA, value) !== S_OK) {
      if (stored !== VT.I4) return DISP_E_OVERFLOW;
      stored = VT.R8;
      writeNumber(emu, stored, result + VARIANT_DATA, value);
    }
    memory.writeU16(result, stored);
    return S_OK;
  };
  const isSmall = (type: number) => [VT.EMPTY, VT.BOOL, VT.I2, VT.UI1, VT.I1].some(small => small === type);
  const resultType = (left: number, right: number): number => {
    const either = (...types: number[]) => types.includes(left) || types.includes(right);
    if (either(VT.DATE)) return left === right ? VT.R8 : VT.DATE;
    if (either(VT.DECIMAL)) return either(VT.R4, VT.R8, VT.BSTR) ? VT.R8 : VT.DECIMAL;
    if (either(VT.CY)) return VT.CY;
    if (either(VT.R8, VT.BSTR) || (either(VT.R4) && either(VT.I4, VT.UI4))) return VT.R8;
    return either(VT.R4) ? VT.R4 : isSmall(left) && isSmall(right) ? VT.I2 : VT.I4;
  };

  const binary = (name: string, compute: (a: number, b: number) => number, typeOf = resultType, whole = false) => {
    oleaut32.register(name, 3, () => { // (left, right, result)
      const left = operand(emu.readArg(0)), right = operand(emu.readArg(1)), result = emu.readArg(2);
      if (left.type === VT.NULL || right.type === VT.NULL) {
        const decided = WITH_NULL[name]?.(left.value, right.value) ?? null;
        return decided === null ? storeNull(result) : store(result, [left.type, right.type].includes(VT.BOOL) ? VT.BOOL : VT.I2, decided);
      }
      if (name === 'VarAdd' && left.text !== undefined && right.text !== undefined) return storeText(result, left.text + right.text);
      if (isMissing(left) || isMissing(right)) return DISP_E_TYPEMISMATCH;
      const [a, b] = whole ? [roundHalfEven(left.value!), roundHalfEven(right.value!)] : [left.value!, right.value!];
      if (!b && /Div|Mod/i.test(name)) return DISP_E_DIVBYZERO;
      const type = typeOf(left.type, right.type);
      if (type !== VT.DECIMAL) return store(result, type, compute(a, b));
      const exactLeft = exactOf(left), exactRight = exactOf(right);
      return exactLeft && exactRight ? storeExact(result, EXACT[name](exactLeft, exactRight)) : DISP_E_OVERFLOW;
    });
  };
  const wholeType = (left: number, right: number) => (isSmall(left) && isSmall(right) ? VT.I2 : VT.I4);
  const logicalType = (left: number, right: number) => (left === VT.BOOL && right === VT.BOOL ? VT.BOOL : wholeType(left, right));
  const quotientType = (left: number, right: number) => (left === VT.R4 && right === VT.R4 ? VT.R4 : resultType(left, right) === VT.DECIMAL ? VT.DECIMAL : VT.R8);
  binary('VarAdd', (a, b) => a + b);
  binary('VarSub', (a, b) => a - b);
  binary('VarMul', (a, b) => a * b);
  binary('VarDiv', (a, b) => a / b, quotientType);
  binary('VarPow', (a, b) => a ** b, () => VT.R8);
  binary('VarIdiv', (a, b) => Math.trunc(a / b), wholeType, true);
  binary('VarMod', (a, b) => a % b, wholeType, true);
  binary('VarAnd', (a, b) => a & b, logicalType, true);
  binary('VarOr', (a, b) => a | b, logicalType, true);
  binary('VarXor', (a, b) => a ^ b, logicalType, true);
  binary('VarEqv', (a, b) => ~(a ^ b), logicalType, true);
  binary('VarImp', (a, b) => ~a | b, logicalType, true);

  const unary = (name: string, compute: (value: number) => number, typeOf: (type: number) => number, exactly?: (value: Decimal) => Decimal) => {
    oleaut32.register(name, 2, () => {
      const given = operand(emu.readArg(0)), result = emu.readArg(1);
      if (given.type === VT.NULL) return storeNull(result);
      if (isMissing(given)) return DISP_E_TYPEMISMATCH;
      return given.exact && exactly ? storeExact(result, exactly(given.exact)) : store(result, typeOf(given.type), compute(given.value!));
    });
  };
  /** Nothing smaller than an Integer, apart from a Byte that stays one */
  const sameType = (type: number): number => (type === VT.BSTR ? VT.R8 : type !== VT.UI1 && isSmall(type) ? VT.I2 : type);
  unary('VarNeg', value => -value, type => (type === VT.UI1 ? VT.I2 : sameType(type)), negate);
  unary('VarAbs', Math.abs, sameType, value => (value.digits < 0n ? negate(value) : value));
  unary('VarFix', Math.trunc, sameType, value => wholePart(value, false));
  unary('VarInt', Math.floor, sameType, value => wholePart(value, true));
  unary('VarNot', value => ~roundHalfEven(value), type => (type === VT.BOOL ? VT.BOOL : isSmall(type) ? VT.I2 : VT.I4));

  const roundTo = (value: number, places: number): number => {
    const rounded = roundHalfEven(value * 10 ** places) / 10 ** places;
    return Number.isFinite(rounded) ? rounded : value;
  };
  oleaut32.register('VarRound', 3, () => { // (value, digits after the point, result)
    const given = operand(emu.readArg(0)), places = emu.readArg(1) | 0, result = emu.readArg(2);
    if (places < 0) return E_INVALIDARG;
    if (given.type === VT.NULL) return storeNull(result);
    if (isMissing(given)) return DISP_E_TYPEMISMATCH;
    if (given.exact) return storeExact(result, roundDecimal(given.exact, Math.min(places, MAX_SCALE)));
    return store(result, sameType(given.type), roundTo(given.value!, places));
  });

  const double = (arg: number): number => {
    const words = new DataView(new ArrayBuffer(8));
    words.setUint32(0, emu.readArg(arg), true);
    words.setUint32(4, emu.readArg(arg + 1), true);
    return words.getFloat64(0, true);
  };
  oleaut32.register('VarR8Pow', 5, () => writeNumber(emu, VT.R8, emu.readArg(4), double(0) ** double(2)));
  oleaut32.register('VarR8Round', 4, () => ((emu.readArg(2) | 0) < 0 ? E_INVALIDARG : writeNumber(emu, VT.R8, emu.readArg(3), roundTo(double(0), emu.readArg(2)))));
  const compare = <T>(a: T, b: T): number => (a < b ? VARCMP_LT : a > b ? VARCMP_GT : VARCMP_EQ);
  oleaut32.register('VarR4CmpR8', 3, () => compare(new Float32Array(new Uint32Array([emu.readArg(0)]).buffer)[0], double(1)));

  // --- Text ---

  /** Empty and Null are no text at all */
  const textOf = ({ type, value, text, exact }: Operand): string | null => {
    if (type === VT.EMPTY || type === VT.NULL) return '';
    if (exact) return decimalText(exact);
    return text ?? (value === null ? null : numberToText(emu, type, value, 0));
  };
  oleaut32.register('VarCat', 3, () => { // (left, right, result)
    const left = operand(emu.readArg(0)), right = operand(emu.readArg(1)), result = emu.readArg(2);
    if (left.type === VT.NULL && right.type === VT.NULL) return storeNull(result);
    const before = textOf(left), after = textOf(right);
    return before === null || after === null ? DISP_E_TYPEMISMATCH : storeText(result, before + after);
  });
  oleaut32.register('VarBstrCat', 3, () => {
    memory.writeU32(emu.readArg(2), allocBstr(emu, readBstr(emu, emu.readArg(0)) + readBstr(emu, emu.readArg(1))));
    return S_OK;
  });
  const compareText = (left: string, right: string, flags: number): number =>
    (flags & NORM_IGNORECASE ? compare(left.toLowerCase(), right.toLowerCase()) : compare(left, right));
  oleaut32.register('VarBstrCmp', 4, () => // (left, right, locale, flags)
    compareText(readBstr(emu, emu.readArg(0)), readBstr(emu, emu.readArg(1)), emu.readArg(3)));

  oleaut32.register('VarCmp', 4, () => { // (left, right, locale, flags)
    const left = operand(emu.readArg(0)), right = operand(emu.readArg(1));
    if (left.type === VT.NULL || right.type === VT.NULL) return VARCMP_NULL;
    const texts = [left, right].filter(({ text }) => text !== undefined).length;
    if (texts === 2) return compareText(left.text!, right.text!, emu.readArg(3));
    if (texts === 1) { // Empty counts as no text, and any number is less than a text
      const other = left.text === undefined ? left : right;
      if (other.type === VT.EMPTY) return compareText(left.text ?? '', right.text ?? '', emu.readArg(3));
      return left.text === undefined ? VARCMP_LT : VARCMP_GT;
    }
    if (isMissing(left) || isMissing(right)) return DISP_E_TYPEMISMATCH;
    const exactLeft = left.exact && right.exact ? left.exact : null;
    return exactLeft ? VARCMP_EQ + compareDecimals(exactLeft, right.exact!) : compare(left.value!, right.value!);
  });
}
