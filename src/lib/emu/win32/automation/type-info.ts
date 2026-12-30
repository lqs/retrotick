import type { Emulator } from '../../emulator';
import { ComClass } from '../com-class';
import { unknownMethods } from '../ole/com-helpers';
import { E_NOTIMPL, S_OK, TYPE_E_ELEMENTNOTFOUND } from './constants';
import type { TypeLibraryInfo, TypeSummary } from './type-library-file';

const IID_ITYPEINFO = '00020401-0000-0000-c000-000000000046';
const SIZEOF_TYPEATTR = 76, NO_MEMBER = 0xFFFFFFFF, SIZEOF_POINTER = 4;
const TKIND_INTERFACE = 3, TKIND_DISPATCH = 4;
/** Slots of IDispatch */
const DISPATCH_SLOTS = 7;

interface TypeInfo { type: TypeSummary; index: number; library: TypeLibraryInfo; owner: number; references: number }

/** ITypeInfo as far as a library is decoded: what a type is, but not its members */
export function createTypeInfos(emu: Emulator): ComClass<TypeInfo> {
  const { memory } = emu;
  const infos: ComClass<TypeInfo> = new ComClass<TypeInfo>(emu, 'ITypeInfo', [3, 1, 1, 2, 2, 3, 3, 5, 3, 3, 4, 8, 6, 6, 3, 4, 4, 3, 3, 2, 2, 2], get => {
    const without = (result: number, answer: number = E_NOTIMPL) => () => {
      if (emu.readArg(result)) memory.writeU32(emu.readArg(result), 0);
      return answer;
    };
    const release = () => { emu.heapAllocSizes.delete(emu.readArg(1)); return 0; };
    return {
      ...unknownMethods(emu, [IID_ITYPEINFO], get, (_, address) => infos.delete(address)),
      3: () => { // GetTypeAttr
        const { type, library } = get(), at = emu.allocHeap(SIZEOF_TYPEATTR), hasTable = type.kind === TKIND_INTERFACE || type.kind === TKIND_DISPATCH;
        for (let i = 0; i < SIZEOF_TYPEATTR; i += 4) memory.writeU32(at + i, 0);
        memory.copyFrom(at, type.guid);
        [library.lcid, 0, NO_MEMBER, NO_MEMBER, 0, SIZEOF_POINTER, type.kind].forEach((value, i) => memory.writeU32(at + 16 + i * 4, value));
        memory.writeU16(at + 50, hasTable ? DISPATCH_SLOTS * SIZEOF_POINTER : 0);
        memory.writeU16(at + 52, SIZEOF_POINTER);
        memory.writeU16(at + 56, library.major);
        memory.writeU16(at + 58, library.minor);
        memory.writeU32(emu.readArg(1), at);
        return S_OK;
      },
      4: without(1), // GetTypeComp
      5: without(2, TYPE_E_ELEMENTNOTFOUND), // GetFuncDesc
      6: without(2, TYPE_E_ELEMENTNOTFOUND), // GetVarDesc
      7: without(4, TYPE_E_ELEMENTNOTFOUND), // GetNames
      8: without(2, TYPE_E_ELEMENTNOTFOUND), // GetRefTypeOfImplType
      9: without(2, TYPE_E_ELEMENTNOTFOUND), // GetImplTypeFlags
      10: () => E_NOTIMPL, // GetIDsOfNames
      11: () => E_NOTIMPL, // Invoke
      12: () => TYPE_E_ELEMENTNOTFOUND, // GetDllEntry
      13: () => { // GetDocumentation
        for (const result of [2, 3, 4, 5]) if (emu.readArg(result)) memory.writeU32(emu.readArg(result), 0);
        return TYPE_E_ELEMENTNOTFOUND;
      },
      14: without(2, TYPE_E_ELEMENTNOTFOUND), // GetRefTypeInfo
      15: without(3, TYPE_E_ELEMENTNOTFOUND), // AddressOfMember
      16: without(3), // CreateInstance
      17: without(2), // GetMops
      18: () => { // GetContainingTypeLib(library, index); the caller gets a reference of its own
        const { owner, index } = get();
        if (emu.readArg(1)) memory.writeU32(emu.readArg(1), owner);
        if (emu.readArg(2)) memory.writeU32(emu.readArg(2), index);
        return emu.tailCall(memory.readU32(memory.readU32(owner) + SIZEOF_POINTER), [owner], () => S_OK); // AddRef
      },
      19: release,
      20: release,
      21: release,
    };
  });
  return infos;
}
