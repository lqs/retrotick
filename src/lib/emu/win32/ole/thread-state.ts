import type { Emulator } from '../../emulator';
import { E_INVALIDARG, S_FALSE, S_OK } from './constants';

const ADDREF = 1, RELEASE = 2, STREAM_READ = 3, STREAM_WRITE = 4, SIZEOF_HRESULT = 4;
const STG_E_READFAULT = 0x8003001E;

/** The object a thread keeps with COM, and results passed through streams */
export function registerThreadState(emu: Emulator): void {
  const ole32 = emu.registerDll('OLE32.DLL'), { memory } = emu;
  const states = new Map<number, number>(), thread = () => emu.currentThread?.id ?? 0;
  const call = (object: number, method: number, args: number[], then: (result: number) => number | undefined): number | undefined =>
    emu.tailCall(memory.readU32(memory.readU32(object) + method * 4), [object, ...args], result => then(result >>> 0));

  ole32.register('CoSetState', 1, () => { // (object)
    const object = emu.readArg(0), id = thread();
    const replace = (): number | undefined => {
      const before = states.get(id);
      if (object) states.set(id, object); else states.delete(id);
      return before ? call(before, RELEASE, [], () => S_OK) : S_OK;
    };
    return object ? call(object, ADDREF, [], replace) : replace();
  });
  ole32.register('CoGetState', 1, () => { // (result)
    const result = emu.readArg(0), object = states.get(thread()) ?? 0;
    if (!result) return E_INVALIDARG;
    memory.writeU32(result, object);
    return object ? call(object, ADDREF, [], () => S_OK) : S_FALSE;
  });

  ole32.register('CoMarshalHresult', 2, () => { // (stream, value)
    const stream = emu.readArg(0), at = emu.allocHeap(SIZEOF_HRESULT);
    if (!stream) return E_INVALIDARG;
    memory.writeU32(at, emu.readArg(1));
    return call(stream, STREAM_WRITE, [at, SIZEOF_HRESULT, 0], result => { emu.heapAllocSizes.delete(at); return result; });
  });
  ole32.register('CoUnmarshalHresult', 2, () => { // (stream, result)
    const stream = emu.readArg(0), target = emu.readArg(1);
    if (!stream || !target) return E_INVALIDARG;
    const at = emu.allocHeap(SIZEOF_HRESULT * 2), count = at + SIZEOF_HRESULT;
    memory.writeU32(count, 0);
    return call(stream, STREAM_READ, [at, SIZEOF_HRESULT, count], result => {
      const whole = memory.readU32(count) === SIZEOF_HRESULT;
      if (whole) memory.writeU32(target, memory.readU32(at));
      emu.heapAllocSizes.delete(at);
      return whole || result >>> 31 ? result : STG_E_READFAULT;
    });
  });
}
