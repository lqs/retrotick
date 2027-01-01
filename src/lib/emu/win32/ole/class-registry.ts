import type { Emulator } from '../../emulator';
import { acceleratorCommand } from '../user32/accelerators';
import { HKEY_CLASSES_ROOT } from '../types';
import { allocWideString, parseGuid, readGuid } from './com-helpers';
import { E_INVALIDARG, REGDB_E_CLASSNOTREG, REGDB_E_KEYMISSING, S_FALSE, S_OK, SIZEOF_GUID } from './constants';
import { readRegistryText, writeRegistryText } from './registry-text';

const MK_E_INVALIDEXTENSION = 0x800401E6;
/** Forms of the name of a class: in full, short, and the name of the program */
const USERCLASSTYPE_FULL = 1, USERCLASSTYPE_APPNAME = 3;
// MSG
const MSG_MESSAGE = 4, MSG_WPARAM = 8;
const READ_CLASS_STG = 'OLE32.DLL:ReadClassStg', WRITE_CLASS_STG = 'OLE32.DLL:WriteClassStg';

/** What the registry tells about a class: its names, what it is replaced by, and how its objects behave */
export function registerClassRegistry(emu: Emulator): void {
  const ole32 = emu.registerDll('OLE32.DLL'), { memory } = emu, arg = (i: number) => emu.readArg(i);
  const classKey = (clsid: number) => `CLSID\\{${readGuid(emu, clsid).toUpperCase()}}`;
  const about = (clsid: number, key = '') => readRegistryText(emu, HKEY_CLASSES_ROOT, classKey(clsid) + (key && `\\${key}`));
  const writeText = (result: number, text: string | null, missing: number): number => {
    memory.writeU32(result, text === null ? 0 : allocWideString(emu, text));
    return text === null ? missing : S_OK;
  };

  ole32.register('ProgIDFromCLSID', 2, () => writeText(arg(1), about(arg(0), 'ProgID'), REGDB_E_CLASSNOTREG));
  ole32.register('OleRegGetUserType', 3, () => { // (class, form, result)
    const form = arg(1);
    if (form < USERCLASSTYPE_FULL || form > USERCLASSTYPE_APPNAME) return E_INVALIDARG;
    const full = about(arg(0));
    return writeText(arg(2), (form === USERCLASSTYPE_FULL ? null : about(arg(0), `AuxUserType\\${form}`)) ?? full, REGDB_E_CLASSNOTREG);
  });
  ole32.register('OleRegGetMiscStatus', 3, () => { // (class, aspect, result)
    const status = about(arg(0), `MiscStatus\\${arg(1)}`) ?? about(arg(0), 'MiscStatus');
    memory.writeU32(arg(2), Number(status ?? 0) >>> 0);
    return status === null && about(arg(0)) === null ? REGDB_E_CLASSNOTREG : S_OK;
  });

  /** One class takes the place of another: for running its objects, or for converting them for good */
  const replacement = (key: string) => ({
    get: (missing: number) => () => { // (old class, new class)
      const other = parseGuid(about(arg(0), key) ?? '');
      memory.copyFrom(arg(1), other ?? memory.slice(arg(0), SIZEOF_GUID).slice());
      return other ? S_OK : missing;
    },
    set: () => { // (old class, new class); the same or none: take it back
      const wanted = arg(1) ? readGuid(emu, arg(1)) : '', none = !/[1-9a-f]/.test(wanted) || wanted === readGuid(emu, arg(0));
      if (about(arg(0)) === null && emu.registryStore?.openKey(HKEY_CLASSES_ROOT, classKey(arg(0))) == null) return REGDB_E_CLASSNOTREG;
      if (none) emu.registryStore?.deleteTree(HKEY_CLASSES_ROOT, `${classKey(arg(0))}\\${key}`);
      else writeRegistryText(emu, HKEY_CLASSES_ROOT, `${classKey(arg(0))}\\${key}`, `{${wanted.toUpperCase()}}`);
      return S_OK;
    },
  });
  const treatAs = replacement('TreatAs'), autoConvert = replacement('AutoConvertTo');
  ole32.register('CoGetTreatAsClass', 2, treatAs.get(S_FALSE));
  ole32.register('CoTreatAsClass', 2, treatAs.set);
  ole32.register('OleGetAutoConvert', 2, autoConvert.get(REGDB_E_KEYMISSING));
  ole32.register('OleSetAutoConvert', 2, autoConvert.set);
  ole32.register('OleDoAutoConvert', 2, () => { // (storage, new class)
    const [storage, result] = [arg(0), arg(1)], read = emu.callApi(READ_CLASS_STG, storage, result);
    if (read !== S_OK) return read;
    const other = parseGuid(about(result, 'AutoConvertTo') ?? '');
    if (!other) return REGDB_E_KEYMISSING;
    memory.copyFrom(result, other);
    return emu.callApi(WRITE_CLASS_STG, storage, result);
  });

  ole32.register('GetClassFile', 2, () => { // (path, class), by the extension of the file
    const extension = /\.[^.\\]*$/.exec(memory.readUTF16String(arg(0)))?.[0];
    const type = extension && readRegistryText(emu, HKEY_CLASSES_ROOT, extension);
    const clsid = type ? parseGuid(readRegistryText(emu, HKEY_CLASSES_ROOT, `${type}\\CLSID`) ?? '') : null;
    memory.copyFrom(arg(1), clsid ?? new Uint8Array(SIZEOF_GUID));
    return clsid ? S_OK : MK_E_INVALIDEXTENSION;
  });

  ole32.register('IsAccelerator', 4, () => { // (table, number of entries, message, command)
    const found = arg(0) && arg(2) ? acceleratorCommand(emu, arg(0), memory.readU32(arg(2) + MSG_MESSAGE), memory.readU32(arg(2) + MSG_WPARAM)) : null;
    if (arg(3)) memory.writeU16(arg(3), found?.command ?? 0);
    return found ? 1 : 0;
  });
}
