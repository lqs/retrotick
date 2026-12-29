import type { Emulator, Win16Module } from '../../emulator';
import type { WindowInfo } from '../../win32/user32/types';

// Win16 USER module — DlgDirSelect family: fetch the selected entry of a directory listing

export function registerWin16UserDlgDir(emu: Emulator, user: Win16Module): void {
  /** Copies the selection without its brackets; returns TRUE for a directory or drive */
  const select = (hDlg: number, lpString: number, nCount: number, controlId: number): number => {
    const hCtl = emu.handles.get<WindowInfo>(hDlg)?.children?.get(controlId);
    const ctl = hCtl ? emu.handles.get<WindowInfo>(hCtl) : null;
    const index = ctl?.cbSelectedIndex ?? ctl?.lbSelectedIndex ?? 0;
    const item = (ctl?.cbItems ?? ctl?.lbItems ?? [])[index] ?? '';

    const drive = /^\[-(.)-\]$/.exec(item);
    const dir = drive ? null : /^\[(.*)\]$/.exec(item);
    const text = drive ? `${drive[1]}:` : dir ? `${dir[1]}\\` : item;
    emu.writeString16(emu.resolveFarPtr(lpString), text, nCount);
    return drive || dir ? 1 : 0;
  };

  const DEFAULT_COUNT = 128; // the variants without a size argument assume a path buffer

  // Ordinal 99: DlgDirSelect(hDlg, lpString, nIDListBox) — 8 bytes (2+4+2)
  // Ordinal 194: DlgDirSelectComboBox(hDlg, lpString, nIDComboBox) — 8 bytes (2+4+2)
  const selectHandler = (): number => {
    const [hDlg, lpString, id] = emu.readPascalArgs16([2, 4, 2]);
    return select(hDlg, lpString, DEFAULT_COUNT, id);
  };
  user.register('DlgDirSelect', 8, selectHandler, 99);
  user.register('DlgDirSelectComboBox', 8, selectHandler, 194);

  // Ordinal 422: DlgDirSelectEx(hDlg, lpString, nCount, nIDListBox) — 10 bytes (2+4+2+2)
  // Ordinal 423: DlgDirSelectComboBoxEx(hDlg, lpString, nCount, nIDComboBox) — 10 bytes
  const selectExHandler = (): number => {
    const [hDlg, lpString, nCount, id] = emu.readPascalArgs16([2, 4, 2, 2]);
    return select(hDlg, lpString, nCount, id);
  };
  user.register('DlgDirSelectEx', 10, selectExHandler, 422);
  user.register('DlgDirSelectComboBoxEx', 10, selectExHandler, 423);
}
