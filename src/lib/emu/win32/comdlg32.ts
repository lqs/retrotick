import type { Emulator } from '../emulator';
import { chooseColor } from './comdlg/choose-color';
import { chooseFont } from './comdlg/choose-font';
import { lastDialogError } from './comdlg/common';
import { chooseFileName, fileTitle } from './comdlg/file-names';
import { registerFindText } from './comdlg/find-text';
import { registerPrintDialogs } from './comdlg/print-dialogs';

export function registerComdlg32(emu: Emulator): void {
  const comdlg32 = emu.registerDll('COMDLG32.DLL'), { memory } = emu;
  for (const suffix of ['A', 'W'] as const) {
    const wide = suffix === 'W';
    comdlg32.register(`GetOpenFileName${suffix}`, 1, () => chooseFileName(emu, emu.readArg(0), suffix, false));
    comdlg32.register(`GetSaveFileName${suffix}`, 1, () => chooseFileName(emu, emu.readArg(0), suffix, true));
    comdlg32.register(`ChooseColor${suffix}`, 1, () => chooseColor(emu, emu.readArg(0), false));
    comdlg32.register(`ChooseFont${suffix}`, 1, () => chooseFont(emu, emu.readArg(0), suffix));
    comdlg32.register(`GetFileTitle${suffix}`, 3, () => { // (path, buffer, size)
      const path = emu.readArg(0);
      return fileTitle(emu, !path ? '' : wide ? memory.readUTF16String(path) : memory.readCString(path), emu.readArg(1), emu.readArg(2) & 0xFFFF, wide);
    });
  }
  comdlg32.register('CommDlgExtendedError', 0, () => lastDialogError(emu));
  registerFindText(emu);
  registerPrintDialogs(emu);
}
