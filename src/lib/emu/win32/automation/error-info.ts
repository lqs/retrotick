import type { Emulator } from '../../emulator';
import { allocBstr } from './bstr';
import { callMethod, ComParts, newShared, type Shared } from './com-parts';
import { IID, S_FALSE, S_OK } from './constants';

interface ErrorInfo extends Shared { guid: Uint8Array; source: string; description: string; helpFile: string; helpContext: number }

const ADD_REF = 1, RELEASE = 2, SIZEOF_GUID = 16;

/** The error that a method explains to its caller: one for each thread */
export function registerErrorInfo(emu: Emulator): void {
  const oleaut32 = emu.registerDll('OLEAUT32.DLL'), { memory } = emu;
  const text = () => (emu.readArg(1) ? memory.readUTF16String(emu.readArg(1)) : '');
  const giveText = (value: string) => { memory.writeU32(emu.readArg(1), value ? allocBstr(emu, value) : 0); return S_OK; };

  let objects: ComParts<ErrorInfo> | null = null;
  const errorInfos = () => objects ??= new ComParts<ErrorInfo>(emu, 'IErrorInfo', [{
    iids: [IID.ERROR_INFO], args: [3, 1, 1, 2, 2, 2, 2, 2],
    methods: get => ({
      3: () => { memory.copyFrom(emu.readArg(1), get().guid); return S_OK; },
      4: () => giveText(get().source),
      5: () => giveText(get().description),
      6: () => giveText(get().helpFile),
      7: () => { memory.writeU32(emu.readArg(1), get().helpContext); return S_OK; },
    }),
  }, {
    iids: [IID.CREATE_ERROR_INFO], args: [3, 1, 1, 2, 2, 2, 2, 2],
    methods: get => ({
      3: () => { get().guid = memory.slice(emu.readArg(1), SIZEOF_GUID).slice(); return S_OK; },
      4: () => { get().source = text(); return S_OK; },
      5: () => { get().description = text(); return S_OK; },
      6: () => { get().helpFile = text(); return S_OK; },
      7: () => { get().helpContext = emu.readArg(1); return S_OK; },
    }),
  }], () => {});

  oleaut32.register('CreateErrorInfo', 1, () => { // (ICreateErrorInfo)
    const info: ErrorInfo = { ...newShared(), guid: new Uint8Array(SIZEOF_GUID), source: '', description: '', helpFile: '', helpContext: 0 };
    memory.writeU32(emu.readArg(0), errorInfos().address(info, IID.CREATE_ERROR_INFO));
    return S_OK;
  });

  const current = new WeakMap<object, number>();
  const thread = (): object => emu.currentThread ?? emu;
  oleaut32.register('SetErrorInfo', 2, () => { // (reserved, IErrorInfo)
    const info = emu.readArg(1), before = current.get(thread());
    current.set(thread(), info);
    const release = () => (before ? callMethod(emu, before, RELEASE, [], () => S_OK) : S_OK);
    return info ? callMethod(emu, info, ADD_REF, [], release) : release();
  });
  oleaut32.register('GetErrorInfo', 2, () => { // (reserved, IErrorInfo), which the caller then owns
    const info = current.get(thread()) ?? 0;
    memory.writeU32(emu.readArg(1), info);
    current.delete(thread());
    return info ? S_OK : S_FALSE;
  });
}
