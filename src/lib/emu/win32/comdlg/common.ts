import type { Emulator } from '../../emulator';

// Errors that CommDlgExtendedError reports
export const CDERR_STRUCTSIZE = 1, CDERR_INITIALIZATION = 2, CDERR_FINDRESFAILURE = 6, CDERR_NOTEMPLATE = 3, CDERR_NOHINSTANCE = 4;
export const PDERR_NODEFAULTPRN = 0x1008, PDERR_RETDEFFAILURE = 0x1003, CFERR_NOFONTS = 0x2001, CFERR_MAXLESSTHANMIN = 0x2002;
export const FNERR_BUFFERTOOSMALL = 0x3003, FRERR_BUFFERLENGTHZERO = 0x4001;

const HELPMSGSTRING = 'commdlg_help';

const errors = new WeakMap<Emulator, number>();

/** Remember why a dialog failed; 0 when it did not. Returns FALSE */
export function dialogError(emu: Emulator, error: number): 0 {
  errors.set(emu, error);
  return 0;
}
export const lastDialogError = (emu: Emulator): number => errors.get(emu) ?? 0;

/** Tell the owner of a dialog that its help button was pressed */
export const helpSender = (emu: Emulator, owner: number, structure: number) => (): void => {
  emu.postMessage(owner, emu.session.messageNumber(HELPMSGSTRING), 0, structure);
};
