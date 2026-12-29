import type { Emulator } from '../emulator';

const RPC_S_OK = 0, RPC_S_INVALID_STRING_UUID = 1705;
const UUID_SIZE = 16;
const UUID_TEXT = /^([\da-f]{8})-([\da-f]{4})-([\da-f]{4})-([\da-f]{4})-([\da-f]{12})$/i;
/** Order in which the text names the bytes of a UUID */
const TEXT_ORDER = [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15];

export function registerRpcrt4(emu: Emulator): void {
  const rpcrt4 = emu.registerDll('RPCRT4.DLL');
  const { memory } = emu;

  rpcrt4.register('UuidCreate', 1, () => {
    const bytes = crypto.getRandomValues(new Uint8Array(UUID_SIZE));
    bytes[7] = (bytes[7] & 0x0F) | 0x40; // version 4
    bytes[8] = (bytes[8] & 0x3F) | 0x80;
    memory.copyFrom(emu.readArg(0), bytes);
    return RPC_S_OK;
  });

  rpcrt4.register('UuidToStringA', 2, () => {
    const uuid = emu.readArg(0), out = emu.readArg(1);
    const text = TEXT_ORDER.map(i => memory.readU8(uuid + i).toString(16).padStart(2, '0')).join('')
      .replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
    const at = emu.allocHeap(text.length + 1);
    memory.writeCString(at, text);
    memory.writeU32(out, at);
    return RPC_S_OK;
  });

  rpcrt4.register('UuidFromStringA', 2, () => {
    const text = emu.readArg(0) ? memory.readCString(emu.readArg(0)) : '00000000-0000-0000-0000-000000000000', uuid = emu.readArg(1);
    if (!UUID_TEXT.test(text)) return RPC_S_INVALID_STRING_UUID;
    const digits = text.replace(/-/g, '');
    TEXT_ORDER.forEach((at, i) => memory.writeU8(uuid + at, parseInt(digits.slice(i * 2, i * 2 + 2), 16)));
    return RPC_S_OK;
  });

  rpcrt4.register('RpcStringFreeA', 1, () => {
    if (emu.readArg(0)) memory.writeU32(emu.readArg(0), 0);
    return RPC_S_OK;
  });
}
