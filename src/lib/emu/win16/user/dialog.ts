import { endModalDialog16 } from './modal-dialog';
import type { Emulator, Win16Module } from '../../emulator';
import type { WindowInfo } from '../../win32/user32/types';
import { getNonClientMetrics } from '../../win32/user32/_helpers';
import type { Win16UserHelpers } from './index';

// Win16 USER module — Dialogs & controls

export function registerWin16UserDialog(emu: Emulator, user: Win16Module, h: Win16UserHelpers): void {
  const getDlgItem = (hDlg: number, id: number): WindowInfo | null => {
    const hChild = emu.handles.get<WindowInfo>(hDlg)?.children?.get(id);
    return hChild ? emu.handles.get<WindowInfo>(hChild) ?? null : null;
  };
  const getText = (wnd: WindowInfo | null): string => wnd?.domInput?.value ?? wnd?.title ?? '';

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 93: GetDlgItemText(hDlg, nIDDlgItem, lpString, nMaxCount) — 10 bytes (2+2+4+2)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('GetDlgItemText', 10, () => {
    const [hDlg, nID, lpString, nMaxCount] = emu.readPascalArgs16([2, 2, 4, 2]);
    return emu.writeString16(emu.resolveFarPtr(lpString), getText(getDlgItem(hDlg, nID)), nMaxCount);
  }, 93);


  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 88: EndDialog(hDlg, nResult_sword) — 4 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('EndDialog', 4, () => {
    const [hDlg, nResult] = emu.readPascalArgs16([2, 2]);
    endModalDialog16(emu, hDlg, nResult);
    return 1;
  }, 88);



  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 91: GetDlgItem(hDlg, nIDDlgItem) — 4 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('GetDlgItem', 4, () => {
    const [hDlg, nIDDlgItem] = emu.readPascalArgs16([2, 2]);
    const dlgWnd = emu.handles.get<WindowInfo>(hDlg);
    const childHwnd = dlgWnd?.children?.get(nIDDlgItem) ?? 0;
    return childHwnd;
  }, 91);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 92: SetDlgItemText(hDlg, nIDDlgItem, lpString) — 8 bytes (2+2+4)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('SetDlgItemText', 8, () => {
    const [hDlg, nIDDlgItem, lpString] = emu.readPascalArgs16([2, 2, 4]);
    const dlgWnd = emu.handles.get<WindowInfo>(hDlg);
    if (dlgWnd) {
      const childHwnd = dlgWnd.children?.get(nIDDlgItem);
      if (childHwnd) {
        const child = emu.handles.get<WindowInfo>(childHwnd);
        if (child && lpString) {
          child.title = emu.memory.readCString(lpString);
          // console.log(`[WIN16] SetDlgItemText(dlg=0x${hDlg.toString(16)}, id=${nIDDlgItem}, "${child.title}")`);
        }
      }
    }
    return 1;
  }, 92);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 94: SetDlgItemInt(hDlg, nID, wValue, bSigned) — 8 bytes (2+2+2+2)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('SetDlgItemInt', 8, () => {
    const [hDlg, nID, wValue, bSigned] = emu.readPascalArgs16([2, 2, 2, 2]);
    const child = getDlgItem(hDlg, nID);
    if (!child) return 0;
    child.title = String(bSigned ? (wValue << 16) >> 16 : wValue);
    if (child.domInput) child.domInput.value = child.title;
    emu.notifyControlOverlays();
    return 1;
  }, 94);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 95: GetDlgItemInt(hDlg, nIDDlgItem, lpTranslated, bSigned) — 10 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('GetDlgItemInt', 10, () => {
    const [hDlg, nID, lpTranslated, bSigned] = emu.readPascalArgs16([2, 2, 4, 2]);
    // Leading blanks and an optional sign, then digits up to the first other character
    const match = /^\s*([+-]?\d+)/.exec(getText(getDlgItem(hDlg, nID)));
    const value = match ? parseInt(match[1], 10) : NaN;
    const ok = bSigned ? value >= -32768 && value <= 32767 : value >= 0 && value <= 65535;
    if (lpTranslated) emu.memory.writeU16(emu.resolveFarPtr(lpTranslated), ok ? 1 : 0);
    return ok ? value & 0xFFFF : 0;
  }, 95);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 96: CheckRadioButton(hDlg, nFirst, nLast, nCheck) — 8 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('CheckRadioButton', 8, () => {
    const [hDlg, nFirst, nLast, nCheck] = emu.readPascalArgs16([2, 2, 2, 2]);
    const wnd = emu.handles.get<WindowInfo>(hDlg);
    if (wnd?.children) {
      for (const [ctrlId, childHwnd] of wnd.children) {
        const child = emu.handles.get<WindowInfo>(childHwnd);
        if (child && ctrlId >= nFirst && ctrlId <= nLast) {
          child.checked = (ctrlId === nCheck) ? 1 : 0;
        }
      }
    }
    return 0;
  }, 96);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 97: CheckDlgButton(hDlg, nID, uCheck) — 6 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('CheckDlgButton', 6, () => {
    const [hDlg, nID, uCheck] = emu.readPascalArgs16([2, 2, 2]);
    const wnd = emu.handles.get<WindowInfo>(hDlg);
    if (wnd?.children) {
      for (const [ctrlId, childHwnd] of wnd.children) {
        if (ctrlId === nID) {
          const child = emu.handles.get<WindowInfo>(childHwnd);
          if (child) child.checked = uCheck & 0x3;
        }
      }
    }
    return 0;
  }, 97);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 98: IsDlgButtonChecked(hDlg, nID) — 4 bytes
  // ───────────────────────────────────────────────────────────────────────────
  user.register('IsDlgButtonChecked', 4, () => {
    const [hDlg, nID] = emu.readPascalArgs16([2, 2]);
    const wnd = emu.handles.get<WindowInfo>(hDlg);
    if (wnd?.children) {
      for (const [ctrlId, childHwnd] of wnd.children) {
        if (ctrlId === nID) {
          const child = emu.handles.get<WindowInfo>(childHwnd);
          if (child) return child.checked ?? 0;
        }
      }
    }
    return 0;
  }, 98);

  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 102: AdjustWindowRect(lpRect_ptr, dwStyle_long, bMenu) — 10 bytes (4+4+2)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('AdjustWindowRect', 10, () => {
    const [lpRect, dwStyle, bMenu] = emu.readPascalArgs16([4, 4, 2]);
    if (lpRect) {
      const { bw, captionH, menuH } = getNonClientMetrics(dwStyle, !!bMenu, true);
      const l = emu.memory.readI16(lpRect) - bw;
      const t = emu.memory.readI16(lpRect + 2) - bw - captionH - menuH;
      const r = emu.memory.readI16(lpRect + 4) + bw;
      const b = emu.memory.readI16(lpRect + 6) + bw;
      emu.memory.writeU16(lpRect, l & 0xFFFF);
      emu.memory.writeU16(lpRect + 2, t & 0xFFFF);
      emu.memory.writeU16(lpRect + 4, r & 0xFFFF);
      emu.memory.writeU16(lpRect + 6, b & 0xFFFF);
    }
    return 1;
  }, 102);



  // ───────────────────────────────────────────────────────────────────────────
  // Ordinal 454: AdjustWindowRectEx(lpRect_ptr, dwStyle_long, bMenu, dwExStyle_long) — 14 bytes (4+4+2+4)
  // ───────────────────────────────────────────────────────────────────────────
  user.register('AdjustWindowRectEx', 14, () => {
    const [lpRect, dwStyle, bMenu, _dwExStyle] = emu.readPascalArgs16([4, 4, 2, 4]);
    if (lpRect) {
      const { bw, captionH, menuH } = getNonClientMetrics(dwStyle, !!bMenu, true);
      const l = emu.memory.readI16(lpRect) - bw;
      const t = emu.memory.readI16(lpRect + 2) - bw - captionH - menuH;
      const r = emu.memory.readI16(lpRect + 4) + bw;
      const b = emu.memory.readI16(lpRect + 6) + bw;
      emu.memory.writeU16(lpRect, l & 0xFFFF);
      emu.memory.writeU16(lpRect + 2, t & 0xFFFF);
      emu.memory.writeU16(lpRect + 4, r & 0xFFFF);
      emu.memory.writeU16(lpRect + 6, b & 0xFFFF);
    }
    return 1;
  }, 454);
}
