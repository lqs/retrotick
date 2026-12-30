import type { Emulator } from '../emulator';

const VK_PROCESSKEY = 0xE5;

/** Numbers of arguments; there is no input method editor, so all calls fail or find nothing */
const CALLS: Record<string, number> = {
  ImmAssociateContext: 2, ImmAssociateContextEx: 3, ImmCreateContext: 0, ImmDestroyContext: 1, ImmDisableIME: 1, ImmEnumInputContext: 3,
  ImmGetCandidateWindow: 3, ImmGetCompositionWindow: 2, ImmGetContext: 1, ImmGetConversionStatus: 3, ImmGetDefaultIMEWnd: 1,
  ImmGetGuideLineA: 4, ImmGetGuideLineW: 4, ImmGetOpenStatus: 1, ImmGetProperty: 2, ImmGetStatusWindowPos: 2, ImmIsIME: 1, ImmNotifyIME: 4,
  ImmSetCandidateWindow: 2, ImmSetCompositionWindow: 2, ImmSetConversionStatus: 3, ImmSetHotKey: 4, ImmSetOpenStatus: 2, ImmSetStatusWindowPos: 2,
  ImmSimulateHotKey: 2, ImmLockIMC: 1, ImmUnlockIMC: 1, ImmLockIMCC: 1, ImmUnlockIMCC: 1, ImmGetHotKey: 4,
};
const WITH_TEXT: Record<string, number> = {
  ImmConfigureIME: 4, ImmEnumRegisterWord: 6, ImmEscape: 4, ImmGetCandidateList: 4, ImmGetCandidateListCount: 2, ImmGetCompositionFont: 2,
  ImmGetCompositionString: 4, ImmGetConversionList: 6, ImmGetDescription: 3, ImmGetIMEFileName: 3, ImmGetRegisterWordStyle: 3, ImmInstallIME: 2,
  ImmIsUIMessage: 4, ImmRegisterWord: 4, ImmSetCompositionFont: 2, ImmSetCompositionString: 6, ImmUnregisterWord: 4,
};

export function registerImm32(emu: Emulator): void {
  const imm32 = emu.registerDll('IMM32.DLL');
  for (const [name, args] of Object.entries(CALLS)) imm32.register(name, args, () => 0);
  for (const [name, args] of Object.entries(WITH_TEXT)) {
    imm32.register(`${name}A`, args, () => 0);
    imm32.register(`${name}W`, args, () => 0);
  }
  imm32.register('ImmReleaseContext', 2, () => 1);
  imm32.register('ImmGetVirtualKey', 1, () => VK_PROCESSKEY);
}
