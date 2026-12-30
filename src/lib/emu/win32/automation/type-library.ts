import type { Emulator } from '../../emulator';
import { searchPath } from '../kernel32/search-path';
import { decodeMBCS } from '../../memory';
import type { RegistryValue } from '../../../registry-store';
import { ComClass } from '../com-class';
import { readGuid, unknownMethods } from '../ole/com-helpers';
import { REG_SZ } from '../types';
import { allocBstr } from './bstr';
import { STANDARD_LIBRARIES, E_NOTIMPL, S_OK, TYPE_E_CANTLOADLIBRARY, TYPE_E_ELEMENTNOTFOUND, TYPE_E_LIBNOTREGISTERED } from './constants';
import { createTypeInfos } from './type-info';
import { readTypeLibrary, type TypeLibraryInfo } from './type-library-file';

const HKEY_CLASSES_ROOT = 0x80000000;
const IID_ITYPELIB = '00020402-0000-0000-c000-000000000046';
const SIZEOF_TLIBATTR = 32, MEMBERID_NIL = -1, PRIMARY_LANGUAGE = 0x3FF;

const registryText = ({ data, wide }: RegistryValue): string =>
  (wide ? String.fromCharCode(...new Uint16Array(data.slice(0, data.length & ~1).buffer)) : decodeMBCS(data)).replace(/\0.*$/s, '');

interface TypeLibrary { info: TypeLibraryInfo; references: number }

export function registerTypeLibrary(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu;

  const typeInfos = createTypeInfos(emu);
  const libraries: ComClass<TypeLibrary> = new ComClass<TypeLibrary>(emu, 'ITypeLib', [3, 1, 1, 1, 3, 3, 3, 2, 2, 6, 4, 6, 2], get => {
    const describe = (index: number, result: number) => {
      const { info } = get(), type = info.types[index];
      memory.writeU32(result, type ? typeInfos.create({ type, index, library: info, owner: emu.readArg(0), references: 1 }) : 0);
      return type ? S_OK : TYPE_E_ELEMENTNOTFOUND;
    };
    return {
      ...unknownMethods(emu, [IID_ITYPELIB], get, (_, address) => libraries.delete(address)),
      3: () => get().info.types.length, // GetTypeInfoCount
      4: () => describe(emu.readArg(1), emu.readArg(2)), // GetTypeInfo
      5: () => { // GetTypeInfoType(index, kind)
        const type = get().info.types[emu.readArg(1)];
        if (type) memory.writeU32(emu.readArg(2), type.kind);
        return type ? S_OK : TYPE_E_ELEMENTNOTFOUND;
      },
      6: () => { // GetTypeInfoOfGuid
        const guid = readGuid(emu, emu.readArg(1));
        return describe(get().info.types.findIndex(type => readGuid(emu, writeGuid(type.guid)) === guid), emu.readArg(2));
      },
      7: () => { // GetLibAttr
        const { info } = get(), at = emu.allocHeap(SIZEOF_TLIBATTR);
        memory.copyFrom(at, info.guid);
        memory.writeU32(at + 16, info.lcid);
        memory.writeU32(at + 20, info.system);
        [info.major, info.minor, info.flags].forEach((value, i) => memory.writeU16(at + 24 + i * 2, value));
        memory.writeU32(emu.readArg(1), at);
        return S_OK;
      },
      8: () => { memory.writeU32(emu.readArg(1), 0); return E_NOTIMPL; }, // GetTypeComp
      9: () => { // GetDocumentation(index, name, description, help context, help file)
        const { info } = get();
        if ((emu.readArg(1) | 0) !== MEMBERID_NIL) return TYPE_E_ELEMENTNOTFOUND;
        [info.name, info.description, null, info.helpFile].forEach((text, i) => {
          const at = emu.readArg(2 + i);
          if (at) memory.writeU32(at, text === null ? info.helpContext : text ? allocBstr(emu, text) : 0);
        });
        return S_OK;
      },
      10: () => { memory.writeU32(emu.readArg(3), 0); return S_OK; }, // IsName
      11: () => { memory.writeU16(emu.readArg(5), 0); return S_OK; }, // FindName
      12: () => { emu.heapAllocSizes.delete(emu.readArg(1)); return 0; }, // ReleaseTLibAttr
    };
  });

  const load = (name: string, result: number): undefined => {
    const path = searchPath(emu, name) ?? emu.resolvePath(name), file = emu.fs.findFile(path, emu.additionalFiles), done = emu.suspendCall();
    const data = file ? emu.fs.fetchFileData(file, emu.additionalFiles, path).catch(() => null) : Promise.resolve(null);
    memory.writeU32(result, 0);
    void data.then(buffer => done(() => {
      const info = buffer && readTypeLibrary(new Uint8Array(buffer));
      if (!info) return TYPE_E_CANTLOADLIBRARY;
      memory.writeU32(result, libraries.create({ info, references: 1 }));
      return S_OK;
    }));
  };
  oleaut32.register('LoadTypeLib', 2, () => load(memory.readUTF16String(emu.readArg(0)), emu.readArg(1)));
  oleaut32.register('LoadTypeLibEx', 3, () => load(memory.readUTF16String(emu.readArg(0)), emu.readArg(2)));

  // --- HKEY_CLASSES_ROOT\TypeLib\{guid}\version\language\win32 ---

  const versionKey = (guid: string, major: number, minor: number) => `TypeLib\\{${guid.toUpperCase()}}\\${major.toString(16)}.${minor.toString(16)}`;
  const setText = (key: string, text: string) => {
    const store = emu.registryStore, created = store?.createKey(HKEY_CLASSES_ROOT, key);
    if (!store || !created) return;
    store.setValue(created.handle, '', REG_SZ, new Uint8Array(Uint16Array.from(`${text}\0`, unit => unit.charCodeAt(0)).buffer), true);
    store.closeKey(created.handle);
  };
  oleaut32.register('RegisterTypeLib', 3, () => { // (library, path, help folder)
    const info = libraries.get(emu.readArg(0))?.info;
    if (!info) return E_NOTIMPL;
    const key = versionKey(readGuid(emu, writeGuid(info.guid)), info.major, info.minor);
    setText(key, info.description || info.name);
    setText(`${key}\\${info.lcid.toString(16)}\\win32`, memory.readUTF16String(emu.readArg(1)));
    setText(`${key}\\FLAGS`, String(info.flags));
    if (emu.readArg(2)) setText(`${key}\\HELPDIR`, memory.readUTF16String(emu.readArg(2)));
    return S_OK;
  });
  let scratch = 0;
  function writeGuid(guid: Uint8Array): number {
    scratch ||= emu.allocHeap(16);
    memory.copyFrom(scratch, guid);
    return scratch;
  }

  /** File registered for a library, in the language asked for, its main language, or none */
  const registeredPath = (guid: number, major: number, minor: number, lcid: number): string | null => {
    const store = emu.registryStore, key = versionKey(readGuid(emu, guid), major, minor);
    for (const language of [lcid, lcid & PRIMARY_LANGUAGE, 0]) {
      const handle = store?.openKey(HKEY_CLASSES_ROOT, `${key}\\${language.toString(16)}\\win32`);
      if (!store || !handle) continue;
      const value = store.queryValue(handle, '');
      store.closeKey(handle);
      if (value) return registryText(value);
    }
    return STANDARD_LIBRARIES.find(library => library.guid === readGuid(emu, guid) && library.major === major)?.path ?? null;
  };
  oleaut32.register('QueryPathOfRegTypeLib', 5, () => { // (guid, major, minor, language, path)
    const path = registeredPath(emu.readArg(0), emu.readArg(1) & 0xFFFF, emu.readArg(2) & 0xFFFF, emu.readArg(3));
    if (path === null) return TYPE_E_LIBNOTREGISTERED;
    memory.writeU32(emu.readArg(4), allocBstr(emu, path));
    return S_OK;
  });
  oleaut32.register('LoadRegTypeLib', 5, () => {
    const path = registeredPath(emu.readArg(0), emu.readArg(1) & 0xFFFF, emu.readArg(2) & 0xFFFF, emu.readArg(3));
    return path === null ? TYPE_E_LIBNOTREGISTERED : load(path, emu.readArg(4));
  });
  oleaut32.register('UnRegisterTypeLib', 5, () => {
    const key = versionKey(readGuid(emu, emu.readArg(0)), emu.readArg(1) & 0xFFFF, emu.readArg(2) & 0xFFFF);
    return emu.registryStore?.deleteTree(HKEY_CLASSES_ROOT, key) ? S_OK : TYPE_E_LIBNOTREGISTERED;
  });
}
