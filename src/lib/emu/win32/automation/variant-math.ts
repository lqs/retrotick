import type { Emulator } from '../../emulator';
import { allocBstr } from './bstr';
import { DISP_E_DIVBYZERO, DISP_E_OVERFLOW, DISP_E_TYPEMISMATCH, S_OK, SIZEOF_VARIANT, VARIANT_DATA, VT } from './constants';
import { readScalar, textToNumber, writeNumber } from './convert';
import { variantData } from './variant';

const VARCMP_LT = 0, VARCMP_EQ = 1, VARCMP_GT = 2, VARCMP_NULL = 3;
const NORM_IGNORECASE = 1;

/** Arithmetic and comparison of variants */
export function registerVariantMath(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu;

  /** Type and value; numbers written as text count as numbers, and null stands for Null */
  const operand = (variant: number): { type: number; value: number | null; text?: string } => {
    const { type, at } = variantData(emu, variant), value = readScalar(emu, type, at);
    if (typeof value !== 'string') return { type, value };
    return { type, value: textToNumber(emu, value, VT.R8, 0), text: value };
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
    if (either(VT.CY)) return VT.CY;
    if (either(VT.R8, VT.BSTR) || (either(VT.R4) && either(VT.I4, VT.UI4))) return VT.R8;
    return either(VT.R4) ? VT.R4 : isSmall(left) && isSmall(right) ? VT.I2 : VT.I4;
  };

  const binary = (name: string, compute: (a: number, b: number) => number, typeOf = resultType, whole = false) => {
    oleaut32.register(name, 3, () => { // (left, right, result)
      const left = operand(emu.readArg(0)), right = operand(emu.readArg(1)), result = emu.readArg(2);
      if (left.type === VT.NULL || right.type === VT.NULL) {
        memory.fill(result, SIZEOF_VARIANT, 0);
        memory.writeU16(result, VT.NULL);
        return S_OK;
      }
      if (name === 'VarAdd' && left.text !== undefined && right.text !== undefined) {
        memory.writeU16(result, VT.BSTR);
        memory.writeU32(result + VARIANT_DATA, allocBstr(emu, left.text + right.text));
        return S_OK;
      }
      if (left.value === null || right.value === null || Number.isNaN(left.value) || Number.isNaN(right.value)) return DISP_E_TYPEMISMATCH;
      const [a, b] = whole ? [Math.round(left.value), Math.round(right.value)] : [left.value, right.value];
      if (!b && /Div|Mod/i.test(name)) return DISP_E_DIVBYZERO;
      return store(result, typeOf(left.type, right.type), compute(a, b));
    });
  };
  const wholeType = (left: number, right: number) => (isSmall(left) && isSmall(right) ? VT.I2 : VT.I4);
  const logicalType = (left: number, right: number) => (left === VT.BOOL && right === VT.BOOL ? VT.BOOL : wholeType(left, right));
  binary('VarAdd', (a, b) => a + b);
  binary('VarSub', (a, b) => a - b);
  binary('VarMul', (a, b) => a * b);
  binary('VarDiv', (a, b) => a / b, (left, right) => (left === VT.R4 && right === VT.R4 ? VT.R4 : VT.R8));
  binary('VarIdiv', (a, b) => Math.trunc(a / b), wholeType, true);
  binary('VarMod', (a, b) => a % b, wholeType, true);
  binary('VarAnd', (a, b) => a & b, logicalType, true);
  binary('VarOr', (a, b) => a | b, logicalType, true);
  binary('VarXor', (a, b) => a ^ b, logicalType, true);

  const unary = (name: string, compute: (value: number) => number, typeOf: (type: number) => number) => {
    oleaut32.register(name, 2, () => {
      const { type, value } = operand(emu.readArg(0));
      return value === null || Number.isNaN(value) ? DISP_E_TYPEMISMATCH : store(emu.readArg(1), typeOf(type), compute(value));
    });
  };
  unary('VarNeg', value => -value, type => (isSmall(type) ? VT.I2 : type === VT.BSTR ? VT.R8 : type));
  unary('VarNot', value => ~Math.round(value), type => (type === VT.BOOL ? VT.BOOL : isSmall(type) ? VT.I2 : VT.I4));

  oleaut32.register('VarCmp', 4, () => { // (left, right, locale, flags)
    const left = operand(emu.readArg(0)), right = operand(emu.readArg(1));
    if (left.type === VT.NULL || right.type === VT.NULL) return VARCMP_NULL;
    if (left.text !== undefined && right.text !== undefined) {
      const fold = (text: string) => (emu.readArg(3) & NORM_IGNORECASE ? text.toLowerCase() : text), a = fold(left.text), b = fold(right.text);
      return a < b ? VARCMP_LT : a > b ? VARCMP_GT : VARCMP_EQ;
    }
    if (left.value === null || right.value === null || Number.isNaN(left.value) || Number.isNaN(right.value)) return DISP_E_TYPEMISMATCH;
    return left.value < right.value ? VARCMP_LT : left.value > right.value ? VARCMP_GT : VARCMP_EQ;
  });
}
