import type { Emulator } from '../emulator';
import { registerBstr } from './automation/bstr';
import { E_NOTIMPL, S_OK, TYPE_E_LIBNOTREGISTERED } from './automation/constants';
import { registerConversions } from './automation/convert';
import { registerCallFunction } from './automation/call-function';
import { registerErrorInfo } from './automation/error-info';
import { registerSafeArray } from './automation/safe-array';
import { registerStandardObjects } from './automation/standard-objects';
import { registerTypeLibrary } from './automation/type-library';
import { registerVariant } from './automation/variant';
import { registerDecimalMath } from './automation/decimal-math';
import { registerParseNumber } from './automation/parse-number';
import { registerVariantFormat } from './automation/variant-format';
import { registerVariantMath } from './automation/variant-math';
import { MK_E_UNAVAILABLE } from './ole/constants';

export function registerOleaut32(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu;
  registerBstr(emu);
  registerConversions(emu);
  registerSafeArray(emu);
  registerVariant(emu);
  registerVariantMath(emu);
  registerDecimalMath(emu);
  registerVariantFormat(emu);
  registerParseNumber(emu);
  registerTypeLibrary(emu);
  registerStandardObjects(emu);
  registerErrorInfo(emu);
  registerCallFunction(emu);

  // Main version in the high word; programs refuse to run with an older one
  const AUTOMATION_MAIN_VERSION = 50, AUTOMATION_BUILD = 0xFFFF;
  oleaut32.register('OaBuildVersion', 0, () => (AUTOMATION_MAIN_VERSION << 16) | AUTOMATION_BUILD);

  /** Fail without leaving anything in the place for the result */
  const refuse = (name: string, args: number, code: number, result = args - 1) => oleaut32.register(name, args, () => {
    if (emu.readArg(result)) memory.writeU32(emu.readArg(result), 0);
    return code;
  });
  // Type libraries are read here, but not written
  refuse('CreateTypeLib', 3, E_NOTIMPL);
  refuse('CreateTypeLib2', 3, E_NOTIMPL);
  refuse('GetRecordInfoFromGuids', 6, TYPE_E_LIBNOTREGISTERED);
  refuse('GetRecordInfoFromTypeInfo', 2, E_NOTIMPL);
  refuse('GetAltMonthNames', 2, S_OK); // only languages with two calendars of months have them
  /** A number for a name that is the same whatever its case; the language is in the high word */
  const hashOf = (wide: boolean) => () => { // (system, locale, name)
    const at = emu.readArg(2), name = at ? (wide ? memory.readUTF16String(at) : memory.readCString(at)).toUpperCase() : '';
    let hash = 0x0DEADBEE;
    for (const ch of name) hash = Math.imul(hash, 37) + ch.charCodeAt(0) | 0;
    return ((emu.readArg(1) & 0xFF) << 16 | (hash >>> 0) % 0xFFF1) >>> 0;
  };
  oleaut32.register('LHashValOfNameSys', 3, hashOf(true));
  oleaut32.register('LHashValOfNameSysA', 3, hashOf(false));
  oleaut32.register('ClearCustData', 1, () => S_OK);
  refuse('CreateDispTypeInfo', 3, E_NOTIMPL);
  refuse('CreateStdDispatch', 4, E_NOTIMPL);
  oleaut32.register('DispGetIDsOfNames', 4, () => E_NOTIMPL);
  oleaut32.register('DispInvoke', 8, () => E_NOTIMPL);
  oleaut32.register('DispGetParam', 5, () => E_NOTIMPL);

  // Installers register the libraries that they have brought
  for (const name of ['DllRegisterServer', 'DllUnregisterServer']) oleaut32.register(name, 0, () => S_OK);

  // There are no other programs that could use a running object
  let lastCookie = 0;
  oleaut32.register('RegisterActiveObject', 4, () => { // (object, class, flags, cookie)
    memory.writeU32(emu.readArg(3), ++lastCookie);
    return S_OK;
  });
  oleaut32.register('RevokeActiveObject', 2, () => S_OK);
  refuse('GetActiveObject', 3, MK_E_UNAVAILABLE);
}
