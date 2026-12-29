import type { Emulator } from '../emulator';

const ERROR_INTERNET_CANNOT_CONNECT = 12029, ERROR_INTERNET_INVALID_URL = 12005;
const INVALID_STATUS_CALLBACK = 0xFFFFFFFF;

/** Programs can open WinINet, but have no connection to the internet */
export function registerWininet(emu: Emulator): void {
  const wininet = emu.registerDll('WININET.DLL');
  const fail = (error: number) => () => { emu.lastError = error; return 0; };

  wininet.register('InternetOpenA', 5, () => emu.handles.alloc('internet', {}));
  wininet.register('InternetCloseHandle', 1, () => { emu.handles.free(emu.readArg(0)); return 1; });
  wininet.register('InternetSetStatusCallback', 2, () => INVALID_STATUS_CALLBACK);
  wininet.register('InternetSetStatusCallbackA', 2, () => INVALID_STATUS_CALLBACK);
  wininet.register('InternetOpenUrlA', 6, fail(ERROR_INTERNET_CANNOT_CONNECT));
  wininet.register('InternetReadFile', 4, fail(ERROR_INTERNET_CANNOT_CONNECT));
  wininet.register('HttpQueryInfoA', 5, fail(ERROR_INTERNET_CANNOT_CONNECT));
  wininet.register('InternetCrackUrlA', 4, fail(ERROR_INTERNET_INVALID_URL));
}
