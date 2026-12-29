import type { Emulator } from '../emulator';
import { ComClass } from './com-class';

const S_OK = 0, S_FALSE = 1;
const E_NOINTERFACE = 0x80004002, E_NOTIMPL = 0x80004001, E_INVALIDARG = 0x80070057;
const IID_IUNKNOWN = 0, IID_IDIRECTMUSIC = 0x6536115A, IID_IDIRECTMUSIC2 = 0x6FC2CAE1;
const SIZEOF_GUID = 16;

export const CLSID_DIRECTMUSIC = 0x636B9F10;

// Stack arguments of the IDirectMusic methods
const DIRECTMUSIC_ARGS = [3, 1, 1, 3, 4, 5, 3, 3, 2, 2, 2, 3];

interface DirectMusic { references: number }

/** DirectMusic on a PC without a synthesizer: it is there, but has no port to play on */
export function createDirectMusicFactory(emu: Emulator): (iid: number, out: number) => number {
  const { memory } = emu;
  const isKnown = (iid: number): boolean => [IID_IUNKNOWN, IID_IDIRECTMUSIC, IID_IDIRECTMUSIC2].includes(memory.readU32(iid));
  const objects = new ComClass<DirectMusic>(emu, 'IDirectMusic', DIRECTMUSIC_ARGS, get => ({
    0: () => { // QueryInterface(this, iid, out)
      const known = isKnown(emu.readArg(1));
      if (known) get().references++;
      memory.writeU32(emu.readArg(2), known ? emu.readArg(0) : 0);
      return known ? S_OK : E_NOINTERFACE;
    },
    1: () => ++get().references,
    2: () => (get().references = Math.max(0, get().references - 1)),
    3: () => S_FALSE, // EnumPort(this, index, caps): no more ports
    4: () => E_NOTIMPL, // CreateMusicBuffer
    5: () => E_NOTIMPL, // CreatePort
    6: () => S_FALSE, // EnumMasterClock
    7: () => E_NOTIMPL, // GetMasterClock
    8: () => E_NOTIMPL, // SetMasterClock
    9: () => S_OK, // Activate(this, enable)
    10: () => { memory.fill(emu.readArg(1), SIZEOF_GUID, 0); return S_OK; }, // GetDefaultPort(this, guid)
    11: () => S_OK, // SetDirectSound(this, directSound, window)
  }));
  return (iid, out) => {
    if (!out) return E_INVALIDARG;
    const known = isKnown(iid);
    memory.writeU32(out, known ? objects.create({ references: 1 }) : 0);
    return known ? S_OK : E_NOINTERFACE;
  };
}
