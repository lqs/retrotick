import type { Emulator } from '../emulator';

const INVALID_HANDLE_VALUE = 0xFFFFFFFF, FAILED = 0xFFFFFFFF;
const ERROR_NO_NETWORK = 1222, ERROR_INVALID_FUNCTION = 1;
const DMLERR_NO_ERROR = 0;

/** Calls whose part of Windows is not emulated, with their number of arguments and the answer that says so */
const CALLS: Record<string, Record<string, [number, number]>> = {
  'ADVAPI32.DLL': { GetFileSecurityA: [5, 0], SetFileSecurityA: [3, 0] },
  'GDI32.DLL': {
    ExtEscape: [6, 0], ResetDCA: [2, 0], GetKerningPairsA: [3, 0], CreateScalableFontResourceA: [4, 0], EnumObjects: [4, FAILED],
    GetEnhMetaFileA: [1, 0], BeginPath: [1, 0], EndPath: [1, 0],
  },
  'IMM32.DLL': { ImmCreateContext: [0, 0], ImmDestroyContext: [1, 0], ImmGetDescriptionA: [3, 0], ImmGetVirtualKey: [1, 0xE5], ImmSetStatusWindowPos: [2, 0] },
  'KERNEL32.DLL': { CreateDirectoryExA: [3, 0], FindFirstChangeNotificationA: [3, INVALID_HANDLE_VALUE], ReadConsoleA: [5, 0], SetProcessWorkingSetSize: [3, 1], SetThreadContext: [2, 0] },
  'MPR.DLL': {
    WNetAddConnectionA: [3, ERROR_NO_NETWORK], WNetAddConnection2A: [4, ERROR_NO_NETWORK], WNetCancelConnectionA: [2, ERROR_NO_NETWORK],
    WNetCancelConnection2A: [3, ERROR_NO_NETWORK], WNetGetLastErrorA: [5, ERROR_INVALID_FUNCTION],
  },
  'SHELL32.DLL': { ExtractIconA: [3, 0], SHAddToRecentDocs: [2, 0], SHGetFileInfo: [5, 0] },
  'USER32.DLL': {
    ArrangeIconicWindows: [1, 0], AttachThreadInput: [3, 1], CallMsgFilterA: [2, 0], CallMsgFilterW: [2, 0], ChangeClipboardChain: [2, 1], SetClipboardViewer: [1, 0],
    DdeFreeDataHandle: [1, 1], DdeFreeStringHandle: [2, 1], DdeGetLastError: [1, DMLERR_NO_ERROR], FreeDDElParam: [2, 1],
    GetClipboardOwner: [0, 0], CreateIconFromResource: [4, 0], CreateIconFromResourceEx: [7, 0],
  },
  'WINSPOOL.DRV': { DeviceCapabilitiesA: [5, FAILED], GetPrinterA: [5, 0], GetPrinterDriverA: [6, 0] },
};

/** Fills in what no module registered */
export function registerUnsupported(emu: Emulator): void {
  for (const [name, calls] of Object.entries(CALLS)) {
    const dll = emu.registerDll(name);
    for (const [call, [args, result]] of Object.entries(calls)) {
      if (!emu.apiDefs.has(`${name}:${call}`)) dll.register(call, args, () => result);
    }
  }
}
