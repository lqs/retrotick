import type { Emulator } from '../../emulator';
import { DISP_E_BADVARTYPE, S_OK, SIZEOF_VARIANT, VARIANT_DATA, VT, VT_BYREF, VT_TYPEMASK } from './constants';

const TWO_WORDS: readonly number[] = [VT.R8, VT.DATE, VT.CY], FLOATS: readonly number[] = [VT.R4, VT.R8, VT.DATE];

/** DispCallFunc: a call whose arguments are variants */
export function registerCallFunction(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu;
  oleaut32.register('DispCallFunc', 8, () => { // (object, method, convention, result type, count, types, arguments, result)
    const [object, method, , resultType, count, types, given, result] = [0, 1, 2, 3, 4, 5, 6, 7].map(i => emu.readArg(i));
    if (FLOATS.includes(resultType)) return DISP_E_BADVARTYPE;
    const args = object ? [object] : [];
    for (let i = 0; i < count; i++) {
      const type = memory.readU16(types + i * 2), at = memory.readU32(given + i * 4) + VARIANT_DATA;
      if (type === VT.VARIANT) for (let word = 0; word < SIZEOF_VARIANT; word += 4) args.push(memory.readU32(at - VARIANT_DATA + word));
      else {
        args.push(memory.readU32(at));
        if (!(type & VT_BYREF) && TWO_WORDS.includes(type & VT_TYPEMASK)) args.push(memory.readU32(at + 4));
      }
    }
    return emu.tailCall(object ? memory.readU32(memory.readU32(object) + method) : method, args, value => {
      if (result) {
        memory.writeU16(result, resultType);
        memory.writeU32(result + VARIANT_DATA, value);
      }
      return S_OK;
    });
  });
}
