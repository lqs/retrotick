import type { Emulator } from '../emulator';
import { ComClass } from './com-class';
import type { ComMethods } from './com-object';

const DP_OK = 0;
const E_NOINTERFACE = 0x80004002, DPERR_INVALIDPARAMS = 0x80070057, DPERR_UNSUPPORTED = 0x80004001;
const DPERR_UNAVAILABLE = 0x887700B4;    // MAKE_DPHRESULT(180)
const DPERR_NOTLOBBIED = 0x8877042E;     // MAKE_DPHRESULT(1070)

const IID_IUNKNOWN = 0;
const IID_LOBBIES = [0xAF465C71, 0x26C66A70, 0x194C220, 0xA303B7C0, 0x2DB72490, 0x2DB72491, 0x2DB72492, 0x2DB72493];

// Stack arguments of the IDirectPlayLobby3 methods
const LOBBY_ARGS = [3, 1, 1, 4, 7, 5, 5, 4, 4, 6, 5, 5, 4, 4, 5, 5, 3, 3, 2];
const ENUM_LOCAL_APPLICATIONS = 7, ENUM_ADDRESS_TYPES = 6, GET_CONNECTION_SETTINGS = 8;

interface Lobby { references: number }

function lobbyMethods(emu: Emulator) {
  return (get: () => Lobby): ComMethods => {
    const methods: ComMethods = {};
    for (let i = 0; i < LOBBY_ARGS.length; i++) methods[i] = () => DPERR_UNSUPPORTED;
    return {
      ...methods,
      0: () => { // QueryInterface(this, iid, out)
        const known = [IID_IUNKNOWN, ...IID_LOBBIES].includes(emu.memory.readU32(emu.readArg(1)));
        if (known) get().references++;
        emu.memory.writeU32(emu.readArg(2), known ? emu.readArg(0) : 0);
        return known ? DP_OK : E_NOINTERFACE;
      },
      1: () => ++get().references,
      2: () => (get().references = Math.max(0, get().references - 1)),
      [ENUM_ADDRESS_TYPES]: () => DP_OK,
      [ENUM_LOCAL_APPLICATIONS]: () => DP_OK,
      // The program was started by the user, not by a lobby
      [GET_CONNECTION_SETTINGS]: () => DPERR_NOTLOBBIED,
    };
  };
}

/** DirectPlay on a PC without network service providers */
export function registerDplayx(emu: Emulator): void {
  const dplayx = emu.registerDll('DPLAYX.DLL');
  const lobbies = new ComClass<Lobby>(emu, 'IDirectPlayLobby3', LOBBY_ARGS, lobbyMethods(emu));

  /** Register a function that programs import by name or by ordinal */
  const register = (name: string, ordinal: number, argCount: number, handler: () => number): void => {
    dplayx.register(name, argCount, handler);
    dplayx.register(`ord_${ordinal}`, argCount, handler);
  };

  register('DirectPlayCreate', 1, 3, () => { // (serviceProvider, out, outer)
    if (!emu.readArg(1)) return DPERR_INVALIDPARAMS;
    emu.memory.writeU32(emu.readArg(1), 0);
    return DPERR_UNAVAILABLE;
  });
  // (callback, context): called once for each service provider
  const enumerate = (): number => emu.readArg(0) ? DP_OK : DPERR_INVALIDPARAMS;
  register('DirectPlayEnumerateA', 2, 2, enumerate);
  register('DirectPlayEnumerateW', 3, 2, enumerate);
  register('DirectPlayEnumerate', 9, 2, enumerate);

  const createLobby = (): number => { // (serviceProvider, out, outer, data, size)
    if (!emu.readArg(1)) return DPERR_INVALIDPARAMS;
    emu.memory.writeU32(emu.readArg(1), lobbies.create({ references: 1 }));
    return DP_OK;
  };
  register('DirectPlayLobbyCreateA', 4, 5, createLobby);
  register('DirectPlayLobbyCreateW', 5, 5, createLobby);
}
