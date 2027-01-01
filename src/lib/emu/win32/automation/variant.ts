import type { Emulator } from '../../emulator';
import { copyBstr, freeBstr } from './bstr';
import {
  DISP_E_BADVARTYPE, DISP_E_TYPEMISMATCH, S_OK, SIZEOF_VARIANT, VARIANT_DATA, VT, VT_ARRAY, VT_BYREF, VT_TYPEMASK,
} from './constants';
import { msToOleDate, oleDateToMs, readNumber, readScalar, writeConverted, writeNumber } from './convert';
import { decimalText, readDecimal } from './decimal';
import { localePreset } from '../kernel32/locale-info';
import { copyArray, destroyArray } from './safe-array';

const ADD_REF = 1, RELEASE = 2;
const HIGHEST_TYPE = 72;

const isObject = (type: number): boolean => type === VT.UNKNOWN || type === VT.DISPATCH;

/** Call AddRef or Release as the last step */
export function callUnknown(emu: Emulator, object: number, method: number, result: number): number | undefined {
  return object ? emu.tailCall(emu.memory.readU32(emu.memory.readU32(object) + method * 4), [object], () => result) : result;
}

/** Give back what a variant holds, except an object: that is returned, and its Release left to the caller */
function dropContent(emu: Emulator, variant: number): number {
  const { memory } = emu, type = memory.readU16(variant), content = memory.readU32(variant + VARIANT_DATA);
  memory.writeU16(variant, VT.EMPTY);
  if (type & VT_BYREF) return 0;
  if (type & VT_ARRAY) destroyArray(emu, content);
  else if (type === VT.BSTR) freeBstr(emu, content);
  return isObject(type) ? content : 0;
}

/** Copy the contents; an object among them still needs its AddRef and is returned */
function duplicate(emu: Emulator, from: number, to: number): number {
  const { memory } = emu, type = memory.readU16(from), content = memory.readU32(from + VARIANT_DATA);
  memory.copyFrom(to, memory.slice(from, SIZEOF_VARIANT).slice());
  if (type & VT_BYREF) return 0;
  if (type & VT_ARRAY) memory.writeU32(to + VARIANT_DATA, copyArray(emu, content));
  else if (type === VT.BSTR) memory.writeU32(to + VARIANT_DATA, copyBstr(emu, content));
  return isObject(type) ? content : 0;
}

/** A DECIMAL fills the whole variant, with the type in its unused first word */
export const dataPlace = (variant: number, type: number): number => (type === VT.DECIMAL ? variant : variant + VARIANT_DATA);

/** Type and place of the data, also of a variant that only refers to it */
export function variantData(emu: Emulator, variant: number): { type: number; at: number } {
  const type = emu.memory.readU16(variant), at = variant + VARIANT_DATA;
  if (!(type & VT_BYREF)) return { type, at: dataPlace(variant, type) };
  const referred = emu.memory.readU32(at);
  return (type & VT_TYPEMASK) === VT.VARIANT ? variantData(emu, referred) : { type: type & ~VT_BYREF, at: referred };
}

export function registerVariant(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu;

  oleaut32.register('VariantInit', 1, () => { memory.writeU16(emu.readArg(0), VT.EMPTY); return S_OK; });
  oleaut32.register('VariantClear', 1, () => {
    const variant = emu.readArg(0);
    if ((memory.readU16(variant) & VT_TYPEMASK) > HIGHEST_TYPE) return DISP_E_BADVARTYPE;
    return callUnknown(emu, dropContent(emu, variant), RELEASE, S_OK);
  });
  oleaut32.register('VariantCopy', 2, () => { // (to, from)
    const to = emu.readArg(0), from = emu.readArg(1);
    if (to === from) return S_OK;
    const dropped = dropContent(emu, to), added = duplicate(emu, from, to);
    const release = () => callUnknown(emu, dropped, RELEASE, S_OK);
    return added ? emu.tailCall(memory.readU32(memory.readU32(added) + ADD_REF * 4), [added], release) : release();
  });
  oleaut32.register('VariantCopyInd', 2, () => { // (to, from): the data themselves in place of a reference
    const to = emu.readArg(0), { type, at } = variantData(emu, emu.readArg(1));
    const source = emu.allocHeap(SIZEOF_VARIANT);
    const size = type === VT.DECIMAL ? SIZEOF_VARIANT : type === VT.R8 || type === VT.DATE || type === VT.CY ? 8 : 4;
    memory.copyFrom(dataPlace(source, type), memory.slice(at, size).slice());
    memory.writeU16(source, type);
    if (to !== emu.readArg(1)) dropContent(emu, to);
    return callUnknown(emu, duplicate(emu, source, to), ADD_REF, S_OK);
  });

  const changeType = (locale: number, typeArg: number): number | undefined => { // (to, from, [locale,] flags, type)
    const to = emu.readArg(0), from = emu.readArg(1), wanted = emu.readArg(typeArg) & 0xFFFF, { type, at } = variantData(emu, from);
    const result = emu.allocHeap(SIZEOF_VARIANT);
    let status: number = S_OK, added = 0;
    if (type === wanted || (isObject(type) && wanted === VT.UNKNOWN)) {
      memory.copyFrom(dataPlace(result, type), memory.slice(at, type === VT.DECIMAL ? SIZEOF_VARIANT : 8).slice());
      memory.writeU16(result, wanted);
      if (to === from && at === dataPlace(from, type)) { memory.writeU16(to, wanted); return S_OK; }
      const copy = emu.allocHeap(SIZEOF_VARIANT);
      added = duplicate(emu, result, copy);
      memory.copyFrom(result, memory.slice(copy, SIZEOF_VARIANT).slice());
    } else {
      const text = type === VT.DECIMAL && wanted === VT.BSTR ? decimalText(readDecimal(emu, at)).replace('.', localePreset(emu, locale).decimalSep) : null;
      const value = text ?? readScalar(emu, type, at);
      if (value === null) return DISP_E_TYPEMISMATCH;
      status = wanted === VT.EMPTY || wanted === VT.NULL ? DISP_E_TYPEMISMATCH
        : type === VT.EMPTY && wanted === VT.BSTR ? writeConverted(emu, VT.BSTR, '', wanted, result + VARIANT_DATA, locale)
          : writeConverted(emu, type, value, wanted, dataPlace(result, wanted), locale);
      memory.writeU16(result, wanted);
    }
    if (status !== S_OK) return status;
    const dropped = dropContent(emu, to);
    memory.copyFrom(to, memory.slice(result, SIZEOF_VARIANT).slice());
    const release = () => callUnknown(emu, dropped, RELEASE, S_OK);
    return added ? emu.tailCall(memory.readU32(memory.readU32(added) + ADD_REF * 4), [added], release) : release();
  };
  oleaut32.register('VariantChangeType', 4, () => changeType(0, 3));
  oleaut32.register('VariantChangeTypeEx', 5, () => changeType(emu.readArg(2), 4));

  // --- Dates ---

  let scratch = 0;
  const dateArgument = (): number => {
    scratch ||= emu.allocHeap(8);
    memory.writeU32(scratch, emu.readArg(0));
    memory.writeU32(scratch + 4, emu.readArg(1));
    return readNumber(emu, VT.DATE, scratch);
  };
  oleaut32.register('VariantTimeToDosDateTime', 4, () => { // (date as two words, dos date, dos time)
    const at = new Date(oleDateToMs(dateArgument())), year = at.getUTCFullYear() - 1980;
    if (!(year >= 0 && year < 128)) return 0;
    memory.writeU16(emu.readArg(2), year << 9 | (at.getUTCMonth() + 1) << 5 | at.getUTCDate());
    memory.writeU16(emu.readArg(3), at.getUTCHours() << 11 | at.getUTCMinutes() << 5 | at.getUTCSeconds() >> 1);
    return 1;
  });
  oleaut32.register('DosDateTimeToVariantTime', 3, () => { // (dos date, dos time, date)
    const date = emu.readArg(0) & 0xFFFF, time = emu.readArg(1) & 0xFFFF;
    const ms = Date.UTC(1980 + (date >> 9), (date >> 5 & 15) - 1, date & 31, time >> 11, time >> 5 & 63, (time & 31) * 2);
    writeNumber(emu, VT.DATE, emu.readArg(2), msToOleDate(ms));
    return 1;
  });
  oleaut32.register('VariantTimeToSystemTime', 3, () => { // (date as two words, SYSTEMTIME)
    const at = new Date(oleDateToMs(dateArgument()));
    if (Number.isNaN(at.getTime())) return 0;
    [at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDay(), at.getUTCDate(), at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds(), 0]
      .forEach((value, i) => memory.writeU16(emu.readArg(2) + i * 2, value));
    return 1;
  });
  oleaut32.register('SystemTimeToVariantTime', 2, () => { // (SYSTEMTIME, date)
    const [year, month, , day, hour, minute, second] = Array.from({ length: 8 }, (_, i) => memory.readU16(emu.readArg(0) + i * 2));
    if (month < 1 || month > 12 || day > 31) return 0;
    writeNumber(emu, VT.DATE, emu.readArg(1), msToOleDate(Date.UTC(year, month - 1, day, hour, minute, second)));
    return 1;
  });
}
