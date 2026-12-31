import { directoryListing } from './directory-listing';
import { selectComboItem } from '../../win32/user32/_helpers';
import type { Emulator } from '../../emulator';
import type { WindowInfo } from '../../win32/user32/types';
import { ansiLength } from '../../memory';

// Win16 USER module — messages of list boxes and combo boxes

// Win16 LB_ messages (WM_USER + offset, different from Win32 0x018x!)
const LB16_ADDSTRING     = 0x0401;
const LB16_INSERTSTRING  = 0x0402;
const LB16_DELETESTRING  = 0x0403;
const LB16_RESETCONTENT  = 0x0405;
const LB16_SETSEL        = 0x0406;
const LB16_SETCURSEL     = 0x0407;
const LB16_GETSEL        = 0x0408;
const LB16_GETCURSEL     = 0x0409;
const LB16_GETTEXT       = 0x040A;
const LB16_GETTEXTLEN    = 0x040B;
const LB16_GETCOUNT      = 0x040C;
const LB16_SETITEMDATA   = 0x041B;
const LB16_GETITEMDATA   = 0x041A;
const LB16_SELECTSTRING  = 0x040D;
const LB16_DIR           = 0x040E;
const LB16_GETTOPINDEX   = 0x040F;
const LB16_FINDSTRING    = 0x0410;
const LB16_GETSELCOUNT   = 0x0411;
const LB16_GETSELITEMS   = 0x0412;
const LB16_SETTABSTOPS   = 0x0413;
const LB16_SETHORIZONTALEXTENT = 0x0415;
const LB16_SETCOLUMNWIDTH = 0x0416;
const LB16_SETTOPINDEX   = 0x0418;
const LB16_SELITEMRANGE  = 0x041C;
const LB16_SETITEMHEIGHT = 0x0421;
const LB16_GETITEMHEIGHT = 0x0422;
const LB16_GETITEMRECT   = 0x0419;
const LB16_FINDSTRINGEXACT = 0x0423;
const LB16_ERR = -1;

// Win16 CB_ messages (WM_USER + offset, different from Win32 0x014x!)
const CB16_GETEDITSEL      = 0x0400;
const CB16_LIMITTEXT       = 0x0401;
const CB16_SETEDITSEL      = 0x0402;
const CB16_ADDSTRING       = 0x0403;
const CB16_DELETESTRING    = 0x0404;
const CB16_DIR             = 0x0405;
const CB16_GETCOUNT        = 0x0406;
const CB16_GETCURSEL       = 0x0407;
const CB16_GETLBTEXT       = 0x0408;
const CB16_GETLBTEXTLEN    = 0x0409;
const CB16_INSERTSTRING    = 0x040A;
const CB16_RESETCONTENT    = 0x040B;
const CB16_FINDSTRING      = 0x040C;
const CB16_SELECTSTRING    = 0x040D;
const CB16_SETCURSEL       = 0x040E;
const CB16_SHOWDROPDOWN    = 0x040F;
const CB16_GETITEMDATA     = 0x0410;
const CB16_SETITEMDATA     = 0x0411;
const CB16_SETITEMHEIGHT   = 0x0413;
const CB16_GETITEMHEIGHT   = 0x0414;
const CB16_SETEXTENDEDUI   = 0x0415;
const CB16_GETEXTENDEDUI   = 0x0416;
const CB16_GETDROPPEDSTATE = 0x0417;
const CB16_FINDSTRINGEXACT = 0x0418;
const CB16_ERR = -1;

// CBS style flags
const CBS_OWNERDRAWFIXED    = 0x0010;
const CBS_OWNERDRAWVARIABLE = 0x0020;
const CBS_HASSTRINGS        = 0x0200;

export function handleComboBoxMessage16(emu: Emulator, wnd: WindowInfo, message: number, wParam: number, lParam: number): number | undefined {
  if (!wnd.cbItems) { wnd.cbItems = []; wnd.cbItemData = []; }
  const style = wnd.style ?? 0;
  const isOwnerDrawNoStrings = ((style & (CBS_OWNERDRAWFIXED | CBS_OWNERDRAWVARIABLE)) !== 0)
    && ((style & CBS_HASSTRINGS) === 0);

  // Helper: generate display text for owner-draw items (drive indices → "C:", etc.)
  function ownerDrawDisplayText(data: number): string {
    if (data >= 0 && data <= 25) return String.fromCharCode(65 + data) + ':';
    return `#${data}`;
  }

  if (message === CB16_ADDSTRING) {
    if (isOwnerDrawNoStrings) {
      wnd.cbItems.push(ownerDrawDisplayText(lParam));
      wnd.cbItemData!.push(lParam);
    } else {
      const addr = emu.resolveFarPtr(lParam);
      const text = addr ? emu.memory.readCString(addr) : '';
      wnd.cbItems.push(text);
      wnd.cbItemData!.push(0);
    }
    return wnd.cbItems.length - 1;
  }
  if (message === CB16_INSERTSTRING) {
    const idx = wParam === 0xFFFF || wParam >= wnd.cbItems.length ? wnd.cbItems.length : wParam;
    if (isOwnerDrawNoStrings) {
      wnd.cbItems.splice(idx, 0, ownerDrawDisplayText(lParam));
      wnd.cbItemData!.splice(idx, 0, lParam);
    } else {
      const addr = emu.resolveFarPtr(lParam);
      const text = addr ? emu.memory.readCString(addr) : '';
      wnd.cbItems.splice(idx, 0, text);
      wnd.cbItemData!.splice(idx, 0, 0);
    }
    return idx;
  }
  if (message === CB16_DELETESTRING) {
    if (wParam >= wnd.cbItems.length) return CB16_ERR;
    wnd.cbItems.splice(wParam, 1);
    wnd.cbItemData!.splice(wParam, 1);
    return wnd.cbItems.length;
  }
  if (message === CB16_RESETCONTENT) {
    wnd.cbItems.length = 0;
    wnd.cbItemData!.length = 0;
    selectComboItem(wnd, undefined);
    return 0;
  }
  if (message === CB16_GETCOUNT) return wnd.cbItems.length;
  if (message === CB16_GETCURSEL) return wnd.cbSelectedIndex ?? CB16_ERR;
  if (message === CB16_SETCURSEL) {
    selectComboItem(wnd, wParam === 0xFFFF ? undefined : wParam);
    return wParam === 0xFFFF ? CB16_ERR : wParam;
  }
  if (message === CB16_GETLBTEXT) {
    if (wParam >= wnd.cbItems.length) return CB16_ERR;
    const addr = emu.resolveFarPtr(lParam);
    if (isOwnerDrawNoStrings) {
      if (addr) emu.memory.writeU32(addr, wnd.cbItemData![wParam] ?? 0);
      return 4;
    }
    const text = wnd.cbItems[wParam];
    if (addr) emu.memory.writeCString(addr, text);
    return text.length;
  }
  if (message === CB16_GETLBTEXTLEN) {
    if (wParam >= wnd.cbItems.length) return CB16_ERR;
    if (isOwnerDrawNoStrings) return 4;
    return wnd.cbItems[wParam].length;
  }
  if (message === CB16_SETITEMDATA) {
    if (wParam >= wnd.cbItems.length) return CB16_ERR;
    wnd.cbItemData![wParam] = lParam;
    return 0;
  }
  if (message === CB16_GETITEMDATA) {
    if (wParam >= wnd.cbItems.length) return CB16_ERR;
    return wnd.cbItemData![wParam] ?? 0;
  }
  if (message === CB16_FINDSTRING) {
    const addr = emu.resolveFarPtr(lParam);
    const search = addr ? emu.memory.readCString(addr).toLowerCase() : '';
    const start = wParam === 0xFFFF ? 0 : (wParam + 1) % wnd.cbItems.length;
    for (let n = 0; n < wnd.cbItems.length; n++) {
      const i = (start + n) % wnd.cbItems.length;
      if (wnd.cbItems[i].toLowerCase().startsWith(search)) return i;
    }
    return CB16_ERR;
  }
  if (message === CB16_FINDSTRINGEXACT) {
    const addr = emu.resolveFarPtr(lParam);
    const search = addr ? emu.memory.readCString(addr).toLowerCase() : '';
    const start = wParam === 0xFFFF ? 0 : (wParam + 1) % wnd.cbItems.length;
    for (let n = 0; n < wnd.cbItems.length; n++) {
      const i = (start + n) % wnd.cbItems.length;
      if (wnd.cbItems[i].toLowerCase() === search) return i;
    }
    return CB16_ERR;
  }
  if (message === CB16_SELECTSTRING) {
    const addr = emu.resolveFarPtr(lParam);
    const search = addr ? emu.memory.readCString(addr).toLowerCase() : '';
    const start = wParam === 0xFFFF ? 0 : (wParam + 1) % wnd.cbItems.length;
    for (let n = 0; n < wnd.cbItems.length; n++) {
      const i = (start + n) % wnd.cbItems.length;
      if (wnd.cbItems[i].toLowerCase().startsWith(search)) {
        selectComboItem(wnd, i);
        return i;
      }
    }
    return CB16_ERR;
  }
  if (message === CB16_DIR) {
    const names = directoryListing(emu, lParam ? emu.memory.readCString(emu.resolveFarPtr(lParam)) : '*.*', wParam);
    wnd.cbItems.push(...names);
    wnd.cbItemData!.push(...names.map(() => 0));
    return wnd.cbItems.length > 0 ? wnd.cbItems.length - 1 : CB16_ERR;
  }
  if (message === CB16_SHOWDROPDOWN) return 0;
  if (message === CB16_SETITEMHEIGHT) { wnd.cbItemHeight = lParam & 0xFFFF; return 0; }
  if (message === CB16_GETITEMHEIGHT) return wnd.cbItemHeight ?? 16;
  if (message === CB16_SETEXTENDEDUI) return 0;
  if (message === CB16_GETEXTENDEDUI) return 0;
  if (message === CB16_GETDROPPEDSTATE) return 0;
  if (message === CB16_GETEDITSEL) return 0;
  if (message === CB16_LIMITTEXT) return 0;
  if (message === CB16_SETEDITSEL) return 0;
  return undefined;
}

export function handleListBoxMessage16(emu: Emulator, wnd: WindowInfo, message: number, wParam: number, lParam: number): number | undefined {
  if (!wnd.lbItems) { wnd.lbItems = []; wnd.lbItemData = []; }

  // Owner-draw without LBS_HASSTRINGS: items are DWORD data, not strings
  const LBS_OWNERDRAWFIXED = 0x0010;
  const LBS_OWNERDRAWVARIABLE = 0x0020;
  const LBS_HASSTRINGS = 0x0040;
  const style = wnd.style ?? 0;
  const isOwnerDrawNoStrings = ((style & (LBS_OWNERDRAWFIXED | LBS_OWNERDRAWVARIABLE)) !== 0)
    && ((style & LBS_HASSTRINGS) === 0);

  if (message === LB16_ADDSTRING) {
    if (isOwnerDrawNoStrings) {
      // lParam IS the data value, not a string pointer
      wnd.lbItems.push('');
      wnd.lbItemData!.push(lParam);
    } else {
      const addr = emu.resolveFarPtr(lParam);
      const text = addr ? emu.memory.readCString(addr) : '';
      wnd.lbItems.push(text);
      wnd.lbItemData!.push(0);
    }
    return wnd.lbItems.length - 1;
  }
  if (message === LB16_INSERTSTRING) {
    const idx = wParam === 0xFFFF || wParam >= wnd.lbItems.length ? wnd.lbItems.length : wParam;
    if (isOwnerDrawNoStrings) {
      wnd.lbItems.splice(idx, 0, '');
      wnd.lbItemData!.splice(idx, 0, lParam);
    } else {
      const addr = emu.resolveFarPtr(lParam);
      const text = addr ? emu.memory.readCString(addr) : '';
      wnd.lbItems.splice(idx, 0, text);
      wnd.lbItemData!.splice(idx, 0, 0);
    }
    return idx;
  }
  if (message === LB16_DELETESTRING) {
    if (wParam >= wnd.lbItems.length) return LB16_ERR;
    wnd.lbItems.splice(wParam, 1);
    wnd.lbItemData!.splice(wParam, 1);
    return wnd.lbItems.length;
  }
  if (message === LB16_RESETCONTENT) {
    wnd.lbItems.length = 0;
    wnd.lbItemData!.length = 0;
    return 0;
  }
  if (message === LB16_GETCOUNT) return wnd.lbItems.length;
  if (message === LB16_GETCURSEL) return wnd.lbSelectedIndex ?? LB16_ERR;
  if (message === LB16_SETCURSEL) {
    wnd.lbSelectedIndex = wParam === 0xFFFF ? undefined : wParam;
    return wParam === 0xFFFF ? LB16_ERR : wParam;
  }
  if (message === LB16_GETTEXT) {
    if (wParam >= wnd.lbItems.length) return LB16_ERR;
    const addr = emu.resolveFarPtr(lParam);
    if (isOwnerDrawNoStrings) {
      // Write DWORD item data (4 bytes)
      if (addr) emu.memory.writeU32(addr, wnd.lbItemData![wParam] ?? 0);
      return 4;
    }
    const text = wnd.lbItems[wParam];
    return addr ? emu.memory.writeCString(addr, text) : ansiLength(text);
  }
  if (message === LB16_GETTEXTLEN) {
    if (wParam >= wnd.lbItems.length) return LB16_ERR;
    if (isOwnerDrawNoStrings) return 4; // sizeof(DWORD)
    return ansiLength(wnd.lbItems[wParam]);
  }
  if (message === LB16_SETITEMDATA) {
    if (wParam >= wnd.lbItems.length) return LB16_ERR;
    wnd.lbItemData![wParam] = lParam;
    return 0;
  }
  if (message === LB16_GETITEMDATA) {
    if (wParam >= wnd.lbItems.length) return LB16_ERR;
    return wnd.lbItemData![wParam] ?? 0;
  }
  if (message === LB16_DIR) {
    const names = directoryListing(emu, lParam ? emu.memory.readCString(emu.resolveFarPtr(lParam)) : '*.*', wParam);
    wnd.lbItems.push(...names);
    wnd.lbItemData!.push(...names.map(() => 0));
    return wnd.lbItems.length > 0 ? wnd.lbItems.length - 1 : LB16_ERR;
  }
  if (message === LB16_SELECTSTRING) {
    const addr = emu.resolveFarPtr(lParam);
    const search = addr ? emu.memory.readCString(addr).toLowerCase() : '';
    const start = wParam === 0xFFFF ? 0 : (wParam + 1) % wnd.lbItems.length;
    for (let n = 0; n < wnd.lbItems.length; n++) {
      const i = (start + n) % wnd.lbItems.length;
      if (wnd.lbItems[i].toLowerCase().startsWith(search)) {
        wnd.lbSelectedIndex = i;
        return i;
      }
    }
    return LB16_ERR;
  }
  if (message === LB16_GETTOPINDEX) return wnd.lbTopIndex ?? 0;
  if (message === LB16_SETTOPINDEX) { wnd.lbTopIndex = wParam; return 0; }
  if (message === LB16_FINDSTRING) {
    const addr = emu.resolveFarPtr(lParam);
    const search = addr ? emu.memory.readCString(addr).toLowerCase() : '';
    const start = wParam === 0xFFFF ? 0 : (wParam + 1) % wnd.lbItems.length;
    for (let n = 0; n < wnd.lbItems.length; n++) {
      const i = (start + n) % wnd.lbItems.length;
      if (wnd.lbItems[i].toLowerCase().startsWith(search)) return i;
    }
    return LB16_ERR;
  }
  if (message === LB16_FINDSTRINGEXACT) {
    const addr = emu.resolveFarPtr(lParam);
    const search = addr ? emu.memory.readCString(addr).toLowerCase() : '';
    const start = wParam === 0xFFFF ? 0 : (wParam + 1) % wnd.lbItems.length;
    for (let n = 0; n < wnd.lbItems.length; n++) {
      const i = (start + n) % wnd.lbItems.length;
      if (wnd.lbItems[i].toLowerCase() === search) return i;
    }
    return LB16_ERR;
  }
  if (message === LB16_GETSELCOUNT) {
    return wnd.lbSelectedIndices?.size ?? (wnd.lbSelectedIndex !== undefined ? 1 : 0);
  }
  if (message === LB16_GETSELITEMS) {
    const maxItems = wParam;
    const bufAddr = emu.resolveFarPtr(lParam);
    let count = 0;
    if (wnd.lbSelectedIndices) {
      for (const idx of wnd.lbSelectedIndices) {
        if (count >= maxItems) break;
        emu.memory.writeU16(bufAddr + count * 2, idx);
        count++;
      }
    }
    return count;
  }
  if (message === LB16_SETTABSTOPS) return 1; // stub
  if (message === LB16_SETHORIZONTALEXTENT) return 0; // stub
  if (message === LB16_SETCOLUMNWIDTH) return 0; // stub
  if (message === LB16_SELITEMRANGE) {
    if (!wnd.lbSelectedIndices) wnd.lbSelectedIndices = new Set();
    const first = lParam & 0xFFFF;
    const last = (lParam >>> 16) & 0xFFFF;
    for (let i = first; i <= last; i++) {
      if (wParam) wnd.lbSelectedIndices.add(i);
      else wnd.lbSelectedIndices.delete(i);
    }
    return 0;
  }
  if (message === LB16_SETITEMHEIGHT) { wnd.lbItemHeight = lParam & 0xFFFF; return 0; }
  if (message === LB16_GETITEMHEIGHT) return wnd.lbItemHeight ?? 16;
  if (message === LB16_GETITEMRECT) {
    const idx = wParam;
    const rectAddr = emu.resolveFarPtr(lParam);
    if (rectAddr) {
      const ih = wnd.lbItemHeight ?? 16;
      const top = (wnd.lbTopIndex ?? 0);
      emu.memory.writeU16(rectAddr, 0); // left
      emu.memory.writeU16(rectAddr + 2, ((idx - top) * ih) & 0xFFFF); // top
      emu.memory.writeU16(rectAddr + 4, wnd.width || 100); // right
      emu.memory.writeU16(rectAddr + 6, (((idx - top) + 1) * ih) & 0xFFFF); // bottom
    }
    return 0;
  }
  if (message === LB16_SETSEL) {
    if (!wnd.lbSelectedIndices) wnd.lbSelectedIndices = new Set();
    if (wParam) {
      if (lParam === -1) { for (let i = 0; i < wnd.lbItems.length; i++) wnd.lbSelectedIndices.add(i); }
      else wnd.lbSelectedIndices.add(lParam & 0xFFFF);
    } else {
      if (lParam === -1) wnd.lbSelectedIndices.clear();
      else wnd.lbSelectedIndices.delete(lParam & 0xFFFF);
    }
    return 0;
  }
  if (message === LB16_GETSEL) {
    return wnd.lbSelectedIndices?.has(wParam) ? 1 : 0;
  }
  return undefined;
}
