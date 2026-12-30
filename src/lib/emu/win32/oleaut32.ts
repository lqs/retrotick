import type { Emulator } from '../emulator';
import { registerBstr } from './automation/bstr';
import { E_NOTIMPL, S_OK } from './automation/constants';
import { registerConversions } from './automation/convert';
import { registerSafeArray } from './automation/safe-array';
import { registerTypeLibrary } from './automation/type-library';
import { registerVariant } from './automation/variant';
import { registerVariantMath } from './automation/variant-math';
import { MK_E_UNAVAILABLE, S_FALSE } from './ole/constants';

export function registerOleaut32(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu;
  registerBstr(emu);
  registerConversions(emu);
  registerSafeArray(emu);
  registerVariant(emu);
  registerVariantMath(emu);
  registerTypeLibrary(emu);

  /** Fail without leaving anything in the place for the result */
  const refuse = (name: string, args: number, code: number, result = args - 1) => oleaut32.register(name, args, () => {
    if (emu.readArg(result)) memory.writeU32(emu.readArg(result), 0);
    return code;
  });
  oleaut32.register('SetErrorInfo', 2, () => S_OK);
  refuse('CreateErrorInfo', 1, E_NOTIMPL);
  refuse('GetErrorInfo', 2, S_FALSE);

  refuse('CreateTypeLib', 3, E_NOTIMPL);
  refuse('CreateDispTypeInfo', 3, E_NOTIMPL);
  refuse('CreateStdDispatch', 4, E_NOTIMPL);
  oleaut32.register('DispGetIDsOfNames', 4, () => E_NOTIMPL);
  oleaut32.register('DispInvoke', 8, () => E_NOTIMPL);
  oleaut32.register('DispGetParam', 5, () => E_NOTIMPL);

  // There are no other programs that could use a running object
  let lastCookie = 0;
  oleaut32.register('RegisterActiveObject', 4, () => { // (object, class, flags, cookie)
    memory.writeU32(emu.readArg(3), ++lastCookie);
    return S_OK;
  });
  oleaut32.register('RevokeActiveObject', 2, () => S_OK);
  refuse('GetActiveObject', 3, MK_E_UNAVAILABLE);
}
