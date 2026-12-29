import type { Emulator } from '../emulator';

// Win16 DDEML module — no DDE partners exist, so conversations never connect

export function registerWin16Ddeml(emu: Emulator): void {
  const ddeml = emu.registerModule16('DDEML');

  const DMLERR_NO_ERROR = 0;
  const DMLERR_NOTPROCESSED = 0x4009;

  // DdeInitialize(pidInst, pfnCallback, afCmd, ulRes) — 16 bytes
  ddeml.register('DdeInitialize', 16, () => {
    const [pidInst] = emu.readPascalArgs16([4, 4, 4, 4]);
    const addr = emu.resolveFarPtr(pidInst);
    if (addr && !emu.memory.readU32(addr)) emu.memory.writeU32(addr, 1);
    return DMLERR_NO_ERROR;
  }, 2);
  ddeml.register('DdeUninitialize', 4, () => 1, 3);
  ddeml.register('DdeConnectList', 20, () => 0, 4);
  ddeml.register('DdeQueryNextServer', 8, () => 0, 5);
  ddeml.register('DdeDisconnectList', 4, () => 0, 6);
  ddeml.register('DdeConnect', 16, () => 0, 7);
  ddeml.register('DdeDisconnect', 4, () => 0, 8);
  ddeml.register('DdeQueryConvInfo', 12, () => 0, 9);
  ddeml.register('DdeSetUserHandle', 12, () => 0, 10);
  ddeml.register('DdeClientTransaction', 28, () => 0, 11);
  ddeml.register('DdeAbandonTransaction', 12, () => 0, 12);
  ddeml.register('DdePostAdvise', 12, () => 1, 13);
  ddeml.register('DdeCreateDataHandle', 24, () => 0, 14);
  ddeml.register('DdeAddData', 16, () => 0, 15);
  ddeml.register('DdeGetData', 16, () => 0, 16);
  ddeml.register('DdeAccessData', 8, () => 0, 17);
  ddeml.register('DdeUnaccessData', 4, () => 0, 18);
  ddeml.register('DdeFreeDataHandle', 4, () => 1, 19);
  ddeml.register('DdeGetLastError', 4, () => DMLERR_NOTPROCESSED, 20);
  ddeml.register('DdeCreateStringHandle', 10, () => 0, 21);
  ddeml.register('DdeFreeStringHandle', 8, () => 1, 22);
  ddeml.register('DdeQueryString', 18, () => 0, 23);
  ddeml.register('DdeKeepStringHandle', 8, () => 1, 24);
  ddeml.register('DdeEnableCallback', 10, () => 1, 26);
  ddeml.register('DdeNameService', 14, () => 0, 27);
  // DdeCmpStringHandles(hsz1, hsz2) → -1 / 0 / 1
  ddeml.register('DdeCmpStringHandles', 8, () => {
    const [a, b] = emu.readPascalArgs16([4, 4]);
    return a === b ? 0 : a < b ? -1 : 1;
  }, 36);
  ddeml.register('DdeReconnect', 4, () => 0, 37);
}
