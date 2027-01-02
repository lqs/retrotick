import type { Emulator } from '../../emulator';
import { dialogStrings } from '../../../dialog-strings';
import { CDERR_INITIALIZATION, CDERR_STRUCTSIZE, dialogError, PDERR_NODEFAULTPRN, PDERR_RETDEFFAILURE } from './common';

const SIZEOF_PRINTDLG = 66, SIZEOF_PRINTDLGEX = 84, SIZEOF_PAGESETUPDLG = 84;
const PD_NOWARNING = 0x80, PD_RETURNDEFAULT = 0x400, PSD_NOWARNING = 0x80, PSD_RETURNDEFAULT = 0x400;
const PD_FLAGS = 20, PSD_FLAGS = 16, OWNER = 4;
/** Handles that a program must not give when it asks for the defaults */
const DEVMODE = 8, DEVNAMES = 12;
const MB_ICONWARNING = 0x30, E_FAIL = 0x80004005, E_INVALIDARG = 0x80070057;

/** There is no printer, which is what these dialogs say before they open */
export function registerPrintDialogs(emu: Emulator): void {
  const comdlg32 = emu.registerDll('COMDLG32.DLL'), { memory } = emu;

  const fail = (owner: number, silent: boolean, result = 0): number | undefined => {
    dialogError(emu, PDERR_NODEFAULTPRN);
    const box = silent ? 0 : emu._kernelGetProcThunk?.('USER32.DLL', 'MessageBoxW') ?? 0;
    if (!box) return result;
    const message = dialogStrings().noPrinter, text = emu.allocHeap((message.length + 1) * 2), title = emu.handles.get<{ title?: string }>(owner)?.title ?? '';
    const caption = emu.allocHeap((title.length + 1) * 2);
    memory.writeUTF16String(text, message);
    memory.writeUTF16String(caption, title);
    return emu.tailCall(box, [owner, text, caption, MB_ICONWARNING], () => result);
  };
  const dialog = (size: number, flagsAt: number, returnDefault: number, noWarning: number) => () => {
    const at = emu.readArg(0);
    if (!at) return dialogError(emu, CDERR_INITIALIZATION);
    if (memory.readU32(at) !== size) return dialogError(emu, CDERR_STRUCTSIZE);
    const flags = memory.readU32(at + flagsAt);
    if (flags & returnDefault && (memory.readU32(at + DEVMODE) || memory.readU32(at + DEVNAMES))) return dialogError(emu, PDERR_RETDEFFAILURE);
    return fail(memory.readU32(at + OWNER), !!(flags & (returnDefault | noWarning)));
  };
  for (const suffix of ['A', 'W']) {
    comdlg32.register(`PrintDlg${suffix}`, 1, dialog(SIZEOF_PRINTDLG, PD_FLAGS, PD_RETURNDEFAULT, PD_NOWARNING));
    comdlg32.register(`PageSetupDlg${suffix}`, 1, dialog(SIZEOF_PAGESETUPDLG, PSD_FLAGS, PSD_RETURNDEFAULT, PSD_NOWARNING));
    comdlg32.register(`PrintDlgEx${suffix}`, 1, () => {
      const at = emu.readArg(0);
      if (!at || memory.readU32(at) !== SIZEOF_PRINTDLGEX) return E_INVALIDARG;
      const flags = memory.readU32(at + PD_FLAGS);
      return fail(memory.readU32(at + OWNER), !!(flags & (PD_RETURNDEFAULT | PD_NOWARNING)), E_FAIL);
    });
  }
}
