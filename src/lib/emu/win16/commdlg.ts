import type { Emulator } from '../emulator';
import { mapSelectorRun, reserveSelectors } from '../ne-heap';
import { lastDialogError } from '../win32/comdlg/common';
import { chooseColor } from '../win32/comdlg/choose-color';
import { chooseFont } from '../win32/comdlg/choose-font';
import { chooseFileName, fileTitle } from '../win32/comdlg/file-names';
import { findText16 } from '../win32/comdlg/find-text16';

// The common dialogs for 16-bit programs

export function registerWin16Commdlg(emu: Emulator): void {
  const commdlg = emu.registerModule16('COMMDLG');

  /** (structure): the address as the program knows it, and as we do */
  const structure = (): [number, number] => { const [raw] = emu.readPascalArgs16([4]); return [raw, emu.resolveFarPtr(raw)]; };
  commdlg.register('GetOpenFileName', 4, () => chooseFileName(emu, structure()[1], 'win16', false), 1);
  commdlg.register('GetSaveFileName', 4, () => chooseFileName(emu, structure()[1], 'win16', true), 2);
  commdlg.register('ChooseColor', 4, () => { const [raw, at] = structure(); return chooseColor(emu, at, true, raw); }, 5);

  // Ordinal 6: FileOpenDlgProc — internal dialog proc, stub
  commdlg.register('FileOpenDlgProc', 10, () => 0, 6);

  // Ordinal 7: FileSaveDlgProc — internal dialog proc, stub
  commdlg.register('FileSaveDlgProc', 10, () => 0, 7);

  commdlg.register('FindText', 4, () => findText16(emu, ...structure(), false), 11);
  commdlg.register('ReplaceText', 4, () => findText16(emu, ...structure(), true), 12);

  // Ordinal 13: FindTextDlgProc — internal dialog proc, stub
  commdlg.register('FindTextDlgProc', 10, () => 0, 13);

  commdlg.register('ChooseFont', 4, () => { const [raw, at] = structure(); return chooseFont(emu, at, 'win16', raw); }, 15);

  // Ordinal 20: PrintDlg(lpPd) — 4 bytes (segptr)
  // Allocate a default DEVMODE16 so callers can read paper size
  commdlg.register('PrintDlg', 4, () => {
    const [lpPdRaw] = emu.readPascalArgs16([4]);
    const lpPd = emu.resolveFarPtr(lpPdRaw);
    if (!lpPd) return 0;

    const DEVMODE_SIZE = 68;
    // hDevMode is a handle, so the structure needs a selector of its own
    const run = reserveSelectors(emu, 1);
    if (!run) return 0;
    mapSelectorRun(emu, run, DEVMODE_SIZE);
    const { selector, addr } = run;

    // dmDeviceName (32 bytes at offset 0)
    const name = 'Default Printer';
    for (let i = 0; i < name.length; i++) emu.memory.writeU8(addr + i, name.charCodeAt(i));

    const DM_ORIENTATION = 0x0001;
    const DM_PAPERSIZE = 0x0002;
    const DM_PAPERLENGTH = 0x0004;
    const DM_PAPERWIDTH = 0x0008;
    emu.memory.writeU16(addr + 32, 0x030A); // dmSpecVersion
    emu.memory.writeU16(addr + 36, DEVMODE_SIZE); // dmSize
    emu.memory.writeU16(addr + 40, DM_ORIENTATION | DM_PAPERSIZE | DM_PAPERLENGTH | DM_PAPERWIDTH); // dmFields
    emu.memory.writeU16(addr + 42, 1);    // dmOrientation = PORTRAIT
    emu.memory.writeU16(addr + 44, 1);    // dmPaperSize = DMPAPER_LETTER
    emu.memory.writeU16(addr + 46, 2794); // dmPaperLength = 279.4mm (11")
    emu.memory.writeU16(addr + 48, 2159); // dmPaperWidth = 215.9mm (8.5")
    emu.memory.writeU16(addr + 56, 300);  // dmPrintQuality = 300 DPI

    // Write hDevMode into PRINTDLG16 at offset +6
    emu.memory.writeU16(lpPd + 6, selector);

    // Write a dummy hDC at offset +10
    const hDC = emu.getWindowDC(emu.mainWindow || 0);
    emu.memory.writeU16(lpPd + 10, hDC);

    return 1; // success
  }, 20);

  // Ordinal 26: CommDlgExtendedError() — 0 bytes
  commdlg.register('CommDlgExtendedError', 0, () => lastDialogError(emu), 26);

  // Ordinal 27: GetFileTitle(lpszFile, lpszTitle, cbBuf) — 10 bytes (4+4+2)
  commdlg.register('GetFileTitle', 10, () => {
    const [path, buffer, size] = emu.readPascalArgs16([4, 4, 2]);
    return fileTitle(emu, path ? emu.memory.readCString(emu.resolveFarPtr(path)) : '', emu.resolveFarPtr(buffer), size, false);
  }, 27);

  // Ordinal 28: WEP(word) — DLL exit procedure
  commdlg.register('WEP', 2, () => 1, 28);
}
