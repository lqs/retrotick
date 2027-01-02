import { registerThreadState } from './ole/thread-state';
import { readGuid } from './ole/com-helpers';
import { registerClassObjects } from './ole/class-objects';
import { registerClassRegistry } from './ole/class-registry';
import { registerClassNames } from './ole/class-names';
import { registerMonikers } from './ole/monikers';
import { registerStorage } from './ole/register-storage';
import { registerUnsupportedOle } from './ole/unsupported';
import { CLSID_DIRECTMUSIC, createDirectMusicFactory } from './dmusic';
import { createMultiMediaStreamFactory } from './amstream';
import { directDrawClass } from './ddraw';
import { CLSID_AMMULTIMEDIASTREAM } from './amstream/constants';
import { standardClass } from './automation/standard-objects';
import { createFileDialogFactory } from './file-dialog';
import type { Emulator } from '../emulator';

const CLSID_DIRECTSOUND = '47d4d946-62e8-11cf-93bc-444553540000';

export function registerOle32(emu: Emulator): void {
  const ole32 = emu.registerDll('OLE32.DLL');

  ole32.register('OleInitialize', 1, () => 0);     // S_OK
  ole32.register('OleUninitialize', 0, () => 0);
  // Main version in the high word; programs refuse to run with another one
  const OLE_MAIN_VERSION = 23, OLE_BUILD = 700;
  for (const name of ['OleBuildVersion', 'CoBuildVersion']) ole32.register(name, 0, () => (OLE_MAIN_VERSION << 16) | OLE_BUILD);
  const createDirectMusic = createDirectMusicFactory(emu);
  const createMultiMediaStream = createMultiMediaStreamFactory(emu);
  const createFileDialog = createFileDialogFactory(emu);
  const createDirectSound = (_: number, result: number) => emu.callApi('DSOUND.DLL:DirectSoundCreate', 0, result, 0);
  /** Classes that the emulator has itself */
  registerClassObjects(emu, clsid => {
    if (clsid === CLSID_DIRECTSOUND) return createDirectSound;
    const first = parseInt(clsid.slice(0, 8), 16);
    if (first === CLSID_AMMULTIMEDIASTREAM) return createMultiMediaStream;
    if (first === CLSID_DIRECTMUSIC) return createDirectMusic;
    return createFileDialog(clsid) ?? directDrawClass(emu, clsid) ?? standardClass(emu, clsid);
  });
  ole32.register('CoLockObjectExternal', 3, () => 0);
  ole32.register('OleSetClipboard', 1, () => 0);
  ole32.register('OleIsCurrentClipboard', 1, () => 1); // S_FALSE
  ole32.register('OleFlushClipboard', 0, () => 0);
  ole32.register('OleNoteObjectVisible', 2, () => 0);
  ole32.register('OleCreateMenuDescriptor', 2, () => 0);
  ole32.register('OleDestroyMenuDescriptor', 1, () => 0);
  ole32.register('ReleaseStgMedium', 1, () => 0);

  ole32.register('CoRegisterMessageFilter', 2, () => {
    const _lpMessageFilter = emu.readArg(0);
    const lplpMessageFilter = emu.readArg(1);
    if (lplpMessageFilter) emu.memory.writeU32(lplpMessageFilter, 0);
    return 0; // S_OK
  });

  ole32.register('CoTaskMemFree', 1, () => 0);

  ole32.register('CoTaskMemAlloc', 1, () => {
    const size = emu.readArg(0);
    return size ? emu.allocHeap(size) : 0;
  });

  ole32.register('CoTaskMemRealloc', 2, () => {
    const ptr = emu.readArg(0);
    const size = emu.readArg(1);
    return emu.reallocHeap(ptr, size);
  });

  // CoReleaseMarshalData(pStm) — no-op for single-process emulator
  ole32.register('CoReleaseMarshalData', 1, () => 0); // S_OK

  // CoMarshalInterface(pStm, riid, pUnk, dwDestContext, pvDestContext, mshlflags) — E_NOTIMPL
  ole32.register('CoMarshalInterface', 6, () => 0x80004001);

  // CoUnmarshalInterface(pStm, riid, ppv) — E_NOTIMPL
  ole32.register('CoUnmarshalInterface', 3, () => 0x80004001);

  ole32.register('CoCreateGuid', 1, () => {
    const guidPtr = emu.readArg(0);
    if (guidPtr) {
      // Write a pseudo-random GUID
      for (let i = 0; i < 16; i++) emu.memory.writeU8(guidPtr + i, (Math.random() * 256) | 0);
    }
    return 0; // S_OK
  });
  ole32.register('RevokeDragDrop', 1, () => 0); // S_OK
  ole32.register('RegisterDragDrop', 2, () => 0); // S_OK

  ole32.register('CoInitializeSecurity', 9, () => 0); // S_OK
  ole32.register('CoSetProxyBlanket', 8, () => 0); // S_OK
  ole32.register('CoInitialize', 1, () => 0); // S_OK
  ole32.register('CoUninitialize', 0, () => 0);
  ole32.register('StringFromGUID2', 3, () => {
    const guidPtr = emu.readArg(0);
    const bufPtr = emu.readArg(1);
    const cchMax = emu.readArg(2);
    if (guidPtr && bufPtr && cchMax >= 39) {
      const str = `{${readGuid(emu, guidPtr).toUpperCase()}}`;
      emu.memory.writeUTF16String(bufPtr, str);
      return str.length + 1;
    }
    return 0;
  });

  // IsEqualGUID(rguid1, rguid2) → BOOL — compare two 16-byte GUIDs
  ole32.register('IsEqualGUID', 2, () => {
    const rguid1 = emu.readArg(0);
    const rguid2 = emu.readArg(1);
    for (let i = 0; i < 16; i++) {
      if (emu.memory.readU8(rguid1 + i) !== emu.memory.readU8(rguid2 + i)) return 0;
    }
    return 1;
  });

  // OleGetClipboard(ppDataObj) — 1 arg
  ole32.register('OleGetClipboard', 1, () => {
    const ppDataObj = emu.readArg(0);
    if (ppDataObj) emu.memory.writeU32(ppDataObj, 0);
    return 0x80004005; // E_FAIL
  });

  registerStorage(emu);
  registerClassNames(emu);
  registerClassRegistry(emu);
  registerMonikers(emu);
  registerUnsupportedOle(emu);
  registerThreadState(emu);
}
