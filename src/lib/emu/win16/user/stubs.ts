import type { Emulator, Win16Module } from '../../emulator';

// Win16 USER module — exports with little or no behavior in the emulator. They still
// need registering: an unknown stack size would unbalance the PASCAL caller's stack.

export function registerWin16UserStubs(emu: Emulator, user: Win16Module): void {
  const lastWordArg = () => emu.readArg16(0);

  user.register('ReplyMessage', 4, () => 0, 115);
  user.register('QuerySendMessage', 10, () => 0, 184);
  user.register('LockInput', 6, () => 1, 226);
  user.register('ExitWindowsExec', 8, () => 0, 246);
  user.register('SendDriverMessage', 12, () => 0, 251);
  user.register('GetDriverModuleHandle', 2, () => 0, 254);
  user.register('DefDriverProc', 16, () => 0, 255);
  user.register('GetDriverInfo', 6, () => 0, 256);
  user.register('GetNextDriver', 6, () => 0, 257);
  user.register('GetNextQueueWindow', 4, () => 0, 274);
  user.register('SetSystemMenu', 4, () => 0, 280);
  user.register('EnableHardwareInput', 2, () => 1, 331);
  user.register('GetQueueStatus', 2, () => 0, 334);

  user.register('GetPriorityClipboardFormat', 6, () => 0, 402); // 0 = clipboard is empty

  // GetDCEx(hWnd, hrgnClip, flags) — 8 bytes (2+2+4)
  user.register('GetDCEx', 8, () => {
    const [hWnd] = emu.readPascalArgs16([2, 2, 4]);
    return emu.getWindowDC(hWnd || emu.mainWindow);
  }, 359);

  // IsCharUpper(ch) / IsCharLower(ch) — 2 bytes, ANSI code page letters
  const isCase = (convert: (s: string) => string) => () => {
    const ch = String.fromCharCode(emu.readArg16(0) & 0xFF);
    return ch.toUpperCase() !== ch.toLowerCase() && ch === convert(ch) ? 1 : 0;
  };
  user.register('IsCharUpper', 2, isCase(s => s.toUpperCase()), 435);
  user.register('IsCharLower', 2, isCase(s => s.toLowerCase()), 436);
}
