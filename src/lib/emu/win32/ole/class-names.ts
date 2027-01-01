import { HKEY_CLASSES_ROOT } from '../types';
import type { Emulator } from '../../emulator';
import { allocWideString, fileTimeNow, parseGuid, readGuid, writeU64 } from './com-helpers';
import { readRegistryText } from './registry-text';
import { CO_E_CLASSSTRING, SIZEOF_GUID, S_OK } from './constants';

/** Class identifiers as text, and by the names that programs register */
export function registerClassNames(emu: Emulator): void {
  const ole32 = emu.registerDll('OLE32.DLL'), { memory } = emu;
  /** The class registered as HKEY_CLASSES_ROOT\<name>\CLSID */
  const registered = (name: string): Uint8Array | null => parseGuid(readRegistryText(emu, HKEY_CLASSES_ROOT, `${name}\\CLSID`) ?? '');
  const fromText = (byName: boolean) => () => {
    const text = emu.readArg(0) ? memory.readUTF16String(emu.readArg(0)) : '';
    const bytes = !text ? new Uint8Array(SIZEOF_GUID) : parseGuid(text) ?? (byName ? registered(text) : null);
    memory.copyFrom(emu.readArg(1), bytes ?? new Uint8Array(SIZEOF_GUID));
    return bytes ? S_OK : CO_E_CLASSSTRING;
  };
  ole32.register('CLSIDFromString', 2, fromText(true));
  ole32.register('CLSIDFromProgID', 2, fromText(true));
  ole32.register('CLSIDFromProgIDEx', 2, fromText(true));
  ole32.register('IIDFromString', 2, fromText(false));
  const toText = () => {
    memory.writeU32(emu.readArg(1), allocWideString(emu, `{${readGuid(emu, emu.readArg(0)).toUpperCase()}}`));
    return S_OK;
  };
  ole32.register('StringFromCLSID', 2, toText);
  ole32.register('StringFromIID', 2, toText);
  ole32.register('CoFileTimeNow', 1, () => { writeU64(emu, emu.readArg(0), fileTimeNow()); return S_OK; });
}
