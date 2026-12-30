import type { Emulator } from '../../emulator';
import { E_FAIL, E_NOTIMPL, OLE_E_BLANK, REGDB_E_CLASSNOTREG, S_FALSE, S_OK } from './constants';

/** Embedding and linking objects of other programs: there are none, and the calls say so. [arguments, result, argument with a result pointer] */
const CALLS: Record<string, [number, number, number?]> = {
  BindMoniker: [4, E_NOTIMPL, 3], CreateItemMoniker: [3, E_NOTIMPL, 2], CreateGenericComposite: [3, E_NOTIMPL, 2], MkParseDisplayName: [4, E_NOTIMPL, 3],
  CoDisconnectObject: [2, S_OK], CoFreeUnusedLibraries: [0, 0], CoGetClassObject: [5, REGDB_E_CLASSNOTREG, 4],
  CoGetTreatAsClass: [2, S_FALSE], CoTreatAsClass: [2, S_OK], CoIsOle1Class: [1, 0], GetClassFile: [2, REGDB_E_CLASSNOTREG],
  CreateDataCache: [4, E_NOTIMPL, 3], OleCreateDefaultHandler: [4, E_NOTIMPL, 3], OleCreateEmbeddingHelper: [6, E_NOTIMPL, 5],
  OleCreate: [7, REGDB_E_CLASSNOTREG, 6], OleCreateFromData: [7, E_FAIL, 6], OleCreateFromFile: [8, REGDB_E_CLASSNOTREG, 7],
  OleCreateLink: [7, E_FAIL, 6], OleCreateLinkFromData: [7, E_FAIL, 6], OleCreateLinkToFile: [7, E_FAIL, 6],
  OleQueryCreateFromData: [1, S_FALSE], OleQueryLinkFromData: [1, S_FALSE], OleLoad: [4, REGDB_E_CLASSNOTREG, 3], OleLoadFromStream: [3, E_FAIL, 2],
  OleSaveToStream: [2, E_FAIL], OleRun: [1, S_OK], OleIsRunning: [1, 0], OleLockRunning: [3, S_OK], OleSetContainedObject: [2, S_OK],
  OleConvertIStorageToOLESTREAM: [2, E_FAIL], OleConvertOLESTREAMToIStorage: [3, E_FAIL], OleConvertOLESTREAMToIStorageEx: [7, E_FAIL],
  GetConvertStg: [1, S_FALSE], SetConvertStg: [2, S_OK], OleGetAutoConvert: [2, REGDB_E_CLASSNOTREG], OleSetAutoConvert: [2, S_OK],
  OleRegEnumFormatEtc: [3, REGDB_E_CLASSNOTREG, 2], OleRegEnumVerbs: [2, REGDB_E_CLASSNOTREG, 1], OleRegGetMiscStatus: [3, S_OK, 2],
  OleRegGetUserType: [3, REGDB_E_CLASSNOTREG, 2], ProgIDFromCLSID: [2, REGDB_E_CLASSNOTREG, 1],
  OleGetIconOfClass: [3, 0], OleGetIconOfFile: [2, 0], OleMetafilePictFromIconAndLabel: [4, 0], OleDuplicateData: [3, 0],
  OleSetMenuDescriptor: [5, S_OK], OleTranslateAccelerator: [3, S_FALSE],
  CreateDataAdviseHolder: [1, E_NOTIMPL, 0], CreateOleAdviseHolder: [1, E_NOTIMPL, 0],
  OleDraw: [4, OLE_E_BLANK], OleSave: [3, E_FAIL],
};
const DRAGDROP_S_CANCEL = 0x40101;

export function registerUnsupportedOle(emu: Emulator): void {
  const ole32 = emu.registerDll('OLE32.DLL');
  for (const [name, [args, result, output]] of Object.entries(CALLS)) {
    ole32.register(name, args, () => {
      const at = output === undefined ? 0 : emu.readArg(output);
      if (at) emu.memory.writeU32(at, 0);
      return result;
    });
  }
  ole32.register('DoDragDrop', 4, () => { // (data, source, effects, effect)
    if (emu.readArg(3)) emu.memory.writeU32(emu.readArg(3), 0);
    return DRAGDROP_S_CANCEL;
  });
}
