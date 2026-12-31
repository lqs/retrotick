import type { Emulator } from '../emulator';

const INVALID_HANDLE_VALUE = 0xFFFFFFFF, FAILED = 0xFFFFFFFF;
const ERROR_NO_NETWORK = 1222, ERROR_INVALID_FUNCTION = 1;
const DMLERR_NO_ERROR = 0;
const E_HANDLE = 0x80070006, E_NOTIMPL = 0x80004001, S_OK = 0, DWM_E_COMPOSITIONDISABLED = 0x80263001;
const ERROR_CALL_NOT_IMPLEMENTED = 120;

/** Calls whose part of Windows is not emulated, with their number of arguments and the answer that says so */
const CALLS: Record<string, Record<string, [number, number]>> = {
  'ADVAPI32.DLL': { GetFileSecurityA: [5, 0], SetFileSecurityA: [3, 0] },
  'COMDLG32.DLL': { ChooseColorA: [1, 0], ChooseColorW: [1, 0] },
  'DWMAPI.DLL': {
    DwmExtendFrameIntoClientArea: [2, DWM_E_COMPOSITIONDISABLED], DwmGetColorizationColor: [2, DWM_E_COMPOSITIONDISABLED],
    DwmGetWindowAttribute: [4, DWM_E_COMPOSITIONDISABLED], DwmSetWindowAttribute: [4, DWM_E_COMPOSITIONDISABLED],
  },
  'GDI32.DLL': {
    GetFontLanguageInfo: [1, 0],
    ExtEscape: [6, 0], ResetDCA: [2, 0], GetKerningPairsA: [3, 0], CreateScalableFontResourceA: [4, 0], EnumObjects: [4, FAILED],
    GetEnhMetaFileA: [1, 0], BeginPath: [1, 0], EndPath: [1, 0],
  },
  'IMM32.DLL': { ImmCreateContext: [0, 0], ImmDestroyContext: [1, 0], ImmGetDescriptionA: [3, 0], ImmGetVirtualKey: [1, 0xE5], ImmSetStatusWindowPos: [2, 0] },
  'KERNEL32.DLL': { GetLogicalProcessorInformationEx: [3, 0], CreateDirectoryExA: [3, 0], FindFirstChangeNotificationA: [3, INVALID_HANDLE_VALUE], ReadConsoleA: [5, 0], SetProcessWorkingSetSize: [3, 1], SetThreadContext: [2, 0] },
  'MPR.DLL': {
    WNetAddConnectionA: [3, ERROR_NO_NETWORK], WNetAddConnection2A: [4, ERROR_NO_NETWORK], WNetCancelConnectionA: [2, ERROR_NO_NETWORK],
    WNetCancelConnection2A: [3, ERROR_NO_NETWORK], WNetGetLastErrorA: [5, ERROR_INVALID_FUNCTION],
  },
  'SHELL32.DLL': { SHFileOperationA: [1, ERROR_CALL_NOT_IMPLEMENTED], SHFileOperationW: [1, ERROR_CALL_NOT_IMPLEMENTED], ExtractIconA: [3, 0], SHAddToRecentDocs: [2, 0], SHGetFileInfo: [5, 0] },
  'SHLWAPI.DLL': { SHAutoComplete: [2, E_NOTIMPL] },
  'USER32.DLL': {
    GetMenuBarInfo: [4, 0], GetMenuInfo: [2, 0], SetMenuInfo: [2, 1], UnregisterHotKey: [2, 1],
    ArrangeIconicWindows: [1, 0], AttachThreadInput: [3, 1], CallMsgFilterA: [2, 0], CallMsgFilterW: [2, 0], ChangeClipboardChain: [2, 1], SetClipboardViewer: [1, 0],
    DdeFreeDataHandle: [1, 1], DdeFreeStringHandle: [2, 1], DdeGetLastError: [1, DMLERR_NO_ERROR], FreeDDElParam: [2, 1],
    GetClipboardOwner: [0, 0], CreateIconFromResource: [4, 0], CreateIconFromResourceEx: [7, 0],
  },
  'UXTHEME.DLL': {
    BeginBufferedAnimation: [8, 0], EndBufferedAnimation: [2, S_OK], BufferedPaintRenderAnimation: [2, 0], BufferedPaintStopAllAnimations: [1, S_OK],
    GetThemeTransitionDuration: [5, E_HANDLE],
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
