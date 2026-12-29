import type { Emulator, Win16Module } from '../../emulator';

// Win16 USER module — Serial/parallel port API (no ports are present)

export function registerWin16UserComm(emu: Emulator, user: Win16Module): void {
  const IE_BADID = -1; // invalid or unsupported device id

  user.register('OpenComm', 8, () => IE_BADID, 200);
  user.register('SetCommState', 4, () => IE_BADID, 201);
  user.register('GetCommState', 6, () => IE_BADID, 202);
  user.register('GetCommError', 6, () => {
    const [, lpStat] = emu.readPascalArgs16([2, 4]);
    // COMSTAT: status(1), cbInQue(2), cbOutQue(2)
    if (lpStat) emu.memory.copyFrom(emu.resolveFarPtr(lpStat), new Uint8Array(5));
    const CE_MODE = 0x8000; // requested mode is not supported / bad id
    return CE_MODE;
  }, 203);
  user.register('ReadComm', 8, () => 0, 204);
  user.register('WriteComm', 8, () => 0, 205);
  user.register('TransmitCommChar', 4, () => IE_BADID, 206);
  user.register('CloseComm', 2, () => IE_BADID, 207);
  user.register('SetCommEventMask', 4, () => 0, 208);
  user.register('GetCommEventMask', 4, () => 0, 209);
  user.register('SetCommBreak', 2, () => IE_BADID, 210);
  user.register('ClearCommBreak', 2, () => IE_BADID, 211);
  user.register('UngetCommChar', 4, () => IE_BADID, 212);
  user.register('BuildCommDCB', 8, () => IE_BADID, 213);
  user.register('EscapeCommFunction', 4, () => IE_BADID, 214);
  user.register('FlushComm', 4, () => IE_BADID, 215);
  user.register('EnableCommNotification', 8, () => 0, 245);
}
