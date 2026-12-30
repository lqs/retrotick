import type { Emulator } from '../emulator';

const ERROR_NO_NETWORK = 1222, ERROR_NOT_CONNECTED = 2250;
const CONNECTION_DIALOG_CANCELLED = 0xFFFFFFFF;

/** Functions with an A and a W form, and the numbers of their arguments */
const WITH_STRINGS: Record<string, number> = {
  WNetAddConnection: 3, WNetAddConnection2: 4, WNetAddConnection3: 5, WNetUseConnection: 8, WNetOpenEnum: 5, WNetEnumResource: 4,
  WNetGetNetworkInformation: 2, WNetGetProviderName: 3, WNetGetResourceInformation: 4, WNetGetResourceParent: 3, WNetGetUser: 3,
  WNetConnectionDialog1: 1, WNetDisconnectDialog1: 1,
};
const ABOUT_CONNECTIONS: Record<string, number> = {
  WNetGetConnection: 3, WNetCancelConnection: 2, WNetCancelConnection2: 3, WNetGetUniversalName: 4,
};

/** The emulated PC is not on a network */
export function registerMpr(emu: Emulator): void {
  const mpr = emu.registerDll('MPR.DLL'), { memory } = emu;
  for (const suffix of ['A', 'W']) {
    for (const [name, args] of Object.entries(WITH_STRINGS)) mpr.register(name + suffix, args, () => ERROR_NO_NETWORK);
    for (const [name, args] of Object.entries(ABOUT_CONNECTIONS)) mpr.register(name + suffix, args, () => ERROR_NOT_CONNECTED);
    mpr.register(`WNetGetLastError${suffix}`, 5, () => { // (error, description, size, provider, size)
      if (emu.readArg(0)) memory.writeU32(emu.readArg(0), 0);
      for (const text of [1, 3]) if (emu.readArg(text) && emu.readArg(text + 1)) memory.writeU16(emu.readArg(text), 0);
      return 0;
    });
  }
  mpr.register('WNetCloseEnum', 1, () => ERROR_NO_NETWORK);
  mpr.register('WNetConnectionDialog', 2, () => CONNECTION_DIALOG_CANCELLED);
  mpr.register('WNetDisconnectDialog', 2, () => CONNECTION_DIALOG_CANCELLED);
}
