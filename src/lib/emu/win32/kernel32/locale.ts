import type { Emulator } from '../../emulator';
import { ERROR_INSUFFICIENT_BUFFER } from '../types';
import { mapText } from './text-mapping';
import { ansiLength, getAnsiCodePage, isLeadByte, leadByteRanges } from '../../memory';
import { localePreset, registerLocaleInfo } from './locale-info';
import { loadSettings, getLocalePreset } from '../../../regional-settings';

export function registerLocale(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');

  const WINDOWS_1252 = 1252;
  kernel32.register('GetACP', 0, () => {
    // Programs without a detected code page get the one of the regional settings
    const codePage = getAnsiCodePage();
    return codePage === WINDOWS_1252 ? getLocalePreset(emu.configuredLcid).ansiCodePage : codePage;
  });

  const CP_ACP = 0, CP_THREAD_ACP = 3;
  /** Code page number, or undefined for the ANSI code page */
  const codePageArg = (index: number): number | undefined => {
    const codePage = emu.readArg(index);
    return codePage === CP_ACP || codePage === CP_THREAD_ACP ? undefined : codePage;
  };

  // CPINFO: MaxCharSize(4) + DefaultChar[2](2) + LeadByte[12](12) = 18 bytes
  kernel32.register('GetCPInfo', 2, () => {
    const ptr = emu.readArg(1);
    const ranges = leadByteRanges(codePageArg(0));
    emu.memory.fill(ptr, 18, 0);
    emu.memory.writeU32(ptr, ranges.length ? 2 : 1); // MaxCharSize
    emu.memory.writeU8(ptr + 4, 0x3F); // DefaultChar = '?'
    ranges.flat().forEach((byte, i) => emu.memory.writeU8(ptr + 6 + i, byte));
    return 1;
  });

  kernel32.register('IsValidCodePage', 1, () => {
    return 1;
  });

  // BOOL GetStringTypeW(DWORD dwInfoType, LPCWSTR lpSrcStr, int cchSrc, LPWORD lpCharType)
  const CT_CTYPE1 = 0x00000001;
  const CT_CTYPE2 = 0x00000002;
  const CT_CTYPE3 = 0x00000003;

  // CT1 flags
  const C1_UPPER  = 0x0001;
  const C1_LOWER  = 0x0002;
  const C1_DIGIT  = 0x0004;
  const C1_SPACE  = 0x0008;
  const C1_PUNCT  = 0x0010;
  const C1_CNTRL  = 0x0020;
  const C1_BLANK  = 0x0040;
  const C1_XDIGIT = 0x0080;
  const C1_ALPHA  = 0x0100;
  const C1_DEFINED = 0x0200;

  kernel32.register('GetStringTypeW', 4, () => {
    const dwInfoType = emu.readArg(0);
    const lpSrcStr = emu.readArg(1);
    const cchSrc = emu.readArg(2) | 0; // signed
    const lpCharType = emu.readArg(3);

    let len = cchSrc;
    if (len < 0) {
      // -1 means null-terminated
      len = 0;
      while (emu.memory.readU16(lpSrcStr + len * 2) !== 0) len++;
      len++; // include null
    }

    for (let i = 0; i < len; i++) {
      const ch = emu.memory.readU16(lpSrcStr + i * 2);
      let flags = 0;
      if (dwInfoType === CT_CTYPE1) {
        if (ch >= 0x41 && ch <= 0x5A) flags |= C1_UPPER | C1_ALPHA | C1_DEFINED;
        else if (ch >= 0x61 && ch <= 0x7A) flags |= C1_LOWER | C1_ALPHA | C1_DEFINED;
        else if (ch >= 0x30 && ch <= 0x39) flags |= C1_DIGIT | C1_XDIGIT | C1_DEFINED;
        else if (ch === 0x20) flags |= C1_SPACE | C1_BLANK | C1_DEFINED;
        else if (ch === 0x09) flags |= C1_SPACE | C1_BLANK | C1_CNTRL | C1_DEFINED;
        else if (ch >= 0x0A && ch <= 0x0D) flags |= C1_SPACE | C1_CNTRL | C1_DEFINED;
        else if (ch < 0x20 || ch === 0x7F) flags |= C1_CNTRL | C1_DEFINED;
        else if (ch >= 0x21 && ch <= 0x2F) flags |= C1_PUNCT | C1_DEFINED;
        else if (ch >= 0x3A && ch <= 0x40) flags |= C1_PUNCT | C1_DEFINED;
        else if (ch >= 0x5B && ch <= 0x60) flags |= C1_PUNCT | C1_DEFINED;
        else if (ch >= 0x7B && ch <= 0x7E) flags |= C1_PUNCT | C1_DEFINED;
        else if (ch > 0x7F) flags |= C1_DEFINED; // non-ASCII: mark as defined
        // xdigit extras: A-F, a-f
        if ((ch >= 0x41 && ch <= 0x46) || (ch >= 0x61 && ch <= 0x66)) flags |= C1_XDIGIT;
      } else if (dwInfoType === CT_CTYPE2) {
        // simplified: return 0 (no strong directionality info)
        flags = 0;
      } else if (dwInfoType === CT_CTYPE3) {
        // simplified: return 0
        flags = 0;
      }
      emu.memory.writeU16(lpCharType + i * 2, flags);
    }
    return 1;
  });

  /** Fill character type info for ANSI string (shared by GetStringTypeA and GetStringTypeExA) */
  function fillCharTypeA(dwInfoType: number, lpSrcStr: number, cchSrc: number, lpCharType: number): number {
    let len = cchSrc;
    if (len < 0) {
      // -1 means null-terminated
      len = 0;
      while (emu.memory.readU8(lpSrcStr + len) !== 0) len++;
      len++; // include null
    }
    for (let i = 0; i < len; i++) {
      const ch = emu.memory.readU8(lpSrcStr + i);
      let flags = 0;
      if (dwInfoType === CT_CTYPE1) {
        if (ch >= 0x41 && ch <= 0x5A) flags |= C1_UPPER | C1_ALPHA | C1_DEFINED;
        else if (ch >= 0x61 && ch <= 0x7A) flags |= C1_LOWER | C1_ALPHA | C1_DEFINED;
        else if (ch >= 0x30 && ch <= 0x39) flags |= C1_DIGIT | C1_XDIGIT | C1_DEFINED;
        else if (ch === 0x20) flags |= C1_SPACE | C1_BLANK | C1_DEFINED;
        else if (ch === 0x09) flags |= C1_SPACE | C1_BLANK | C1_CNTRL | C1_DEFINED;
        else if (ch >= 0x0A && ch <= 0x0D) flags |= C1_SPACE | C1_CNTRL | C1_DEFINED;
        else if (ch < 0x20 || ch === 0x7F) flags |= C1_CNTRL | C1_DEFINED;
        else if (ch >= 0x21 && ch <= 0x2F) flags |= C1_PUNCT | C1_DEFINED;
        else if (ch >= 0x3A && ch <= 0x40) flags |= C1_PUNCT | C1_DEFINED;
        else if (ch >= 0x5B && ch <= 0x60) flags |= C1_PUNCT | C1_DEFINED;
        else if (ch >= 0x7B && ch <= 0x7E) flags |= C1_PUNCT | C1_DEFINED;
        else if (ch > 0x7F) flags |= C1_DEFINED; // high ANSI
        if ((ch >= 0x41 && ch <= 0x46) || (ch >= 0x61 && ch <= 0x66)) flags |= C1_XDIGIT;
      }
      // CT_CTYPE2 and CT_CTYPE3: leave as 0 (simplified)
      emu.memory.writeU16(lpCharType + i * 2, flags);
    }
    return 1;
  }

  // GetStringTypeA(Locale, dwInfoType, lpSrcStr, cchSrc, lpCharType)
  kernel32.register('GetStringTypeA', 5, () => {
    const _locale = emu.readArg(0);
    const dwInfoType = emu.readArg(1);
    const lpSrcStr = emu.readArg(2);
    const cchSrc = emu.readArg(3) | 0;
    const lpCharType = emu.readArg(4);
    return fillCharTypeA(dwInfoType, lpSrcStr, cchSrc, lpCharType);
  });

  // GetStringTypeExA(Locale, dwInfoType, lpSrcStr, cchSrc, lpCharType)
  kernel32.register('GetStringTypeExA', 5, () => {
    const _locale = emu.readArg(0);
    const dwInfoType = emu.readArg(1);
    const lpSrcStr = emu.readArg(2);
    const cchSrc = emu.readArg(3) | 0;
    const lpCharType = emu.readArg(4);
    return fillCharTypeA(dwInfoType, lpSrcStr, cchSrc, lpCharType);
  });

  const LCMAP_LOWERCASE = 0x00000100;
  const LCMAP_UPPERCASE = 0x00000200;
  const LCMAP_SORTKEY   = 0x00000400;

  kernel32.register('LCMapStringA', 6, () => {
    const _locale = emu.readArg(0);
    const dwMapFlags = emu.readArg(1);
    const lpSrcStr = emu.readArg(2);
    let cchSrc = emu.readArg(3) | 0;
    const lpDestStr = emu.readArg(4);
    const cchDest = emu.readArg(5);

    if (cchSrc === -1) {
      cchSrc = 0;
      while (emu.memory.readU8(lpSrcStr + cchSrc) !== 0) cchSrc++;
      cchSrc++; // include null
    }

    if (dwMapFlags & LCMAP_SORTKEY) {
      // Sort key: produce simplified byte sequence (char + 1 for each byte, terminated by 0x01 0x01 0x00)
      const needed = cchSrc + 3;
      if (cchDest === 0) return needed;
      const n = Math.min(cchSrc, cchDest - 3);
      for (let i = 0; i < n; i++) {
        const ch = emu.memory.readU8(lpSrcStr + i);
        const lower = (ch >= 0x41 && ch <= 0x5A) ? ch + 0x20 : ch;
        emu.memory.writeU8(lpDestStr + i, lower + 1);
      }
      if (n + 2 < cchDest) { emu.memory.writeU8(lpDestStr + n, 0x01); emu.memory.writeU8(lpDestStr + n + 1, 0x01); emu.memory.writeU8(lpDestStr + n + 2, 0x00); }
      return n + 3;
    }

    if (cchDest === 0) return cchSrc;
    const n = Math.min(cchSrc, cchDest);
    for (let i = 0; i < n; i++) {
      let ch = emu.memory.readU8(lpSrcStr + i);
      if (dwMapFlags & LCMAP_LOWERCASE) {
        if (ch >= 0x41 && ch <= 0x5A) ch += 0x20;
      } else if (dwMapFlags & LCMAP_UPPERCASE) {
        if (ch >= 0x61 && ch <= 0x7A) ch -= 0x20;
      }
      emu.memory.writeU8(lpDestStr + i, ch);
    }
    return n;
  });

  kernel32.register('LCMapStringW', 6, () => {
    const _locale = emu.readArg(0);
    const dwMapFlags = emu.readArg(1);
    const lpSrcStr = emu.readArg(2);
    let cchSrc = emu.readArg(3) | 0;
    const lpDestStr = emu.readArg(4);
    const cchDest = emu.readArg(5);

    if (cchSrc === -1) {
      cchSrc = 0;
      while (emu.memory.readU16(lpSrcStr + cchSrc * 2) !== 0) cchSrc++;
      cchSrc++; // include null
    }

    if (dwMapFlags & LCMAP_SORTKEY) {
      // Sort key: output byte array (not wide), 1 byte per char + separators + null
      const needed = cchSrc + 3;
      if (cchDest === 0) return needed;
      const n = Math.min(cchSrc, cchDest - 3);
      for (let i = 0; i < n; i++) {
        const ch = emu.memory.readU16(lpSrcStr + i * 2);
        const lower = (ch >= 0x41 && ch <= 0x5A) ? ch + 0x20 : ch;
        emu.memory.writeU8(lpDestStr + i, (lower < 0xFF ? lower : 0xFF) + 1);
      }
      if (n + 2 < cchDest) { emu.memory.writeU8(lpDestStr + n, 0x01); emu.memory.writeU8(lpDestStr + n + 1, 0x01); emu.memory.writeU8(lpDestStr + n + 2, 0x00); }
      return n + 3;
    }

    const text = mapText(String.fromCharCode(...new Uint16Array(emu.memory.slice(lpSrcStr, cchSrc * 2).buffer)), dwMapFlags);
    if (cchDest === 0) return text.length;
    if (cchDest < text.length) { emu.lastError = ERROR_INSUFFICIENT_BUFFER; return 0; }
    for (let i = 0; i < text.length; i++) emu.memory.writeU16(lpDestStr + i * 2, text.charCodeAt(i));
    return text.length;
  });

  registerLocaleInfo(emu);

  kernel32.register('GetOEMCP', 0, () => {
    return getLocalePreset(emu.configuredLcid).oemCodePage;
  });
  kernel32.register('GetUserDefaultLCID', 0, () => {
    return emu.configuredLcid;
  });
  kernel32.register('GetSystemDefaultLCID', 0, () => emu.configuredLcid);
  kernel32.register('GetThreadLocale', 0, () => emu.configuredLcid);
  kernel32.register('IsDBCSLeadByte', 1, () => isLeadByte(emu.readArg(0) & 0xFF) ? 1 : 0);
  kernel32.register('IsDBCSLeadByteEx', 2, () => isLeadByte(emu.readArg(1) & 0xFF, codePageArg(0)) ? 1 : 0);
  kernel32.register('GetUserDefaultLangID', 0, () => emu.configuredLcid & 0xFFFF);
  kernel32.register('GetSystemDefaultLangID', 0, () => emu.configuredLcid & 0xFFFF);

  // --- Date/Time formatting helpers ---

  const DATE_SHORTDATE = 0x00000001;
  const DATE_LONGDATE  = 0x00000002;
  const TIME_NOSECONDS = 0x00000002;
  const TIME_FORCE24HOURFORMAT = 0x00000008;

  /** Read a SYSTEMTIME struct (16 bytes) or return current time if ptr is 0 */
  function readSystemTime(ptr: number): { year: number; month: number; dow: number; day: number; hour: number; min: number; sec: number } {
    if (ptr === 0) {
      const now = new Date();
      return { year: now.getFullYear(), month: now.getMonth() + 1, dow: now.getDay(), day: now.getDate(), hour: now.getHours(), min: now.getMinutes(), sec: now.getSeconds() };
    }
    return {
      year: emu.memory.readU16(ptr),
      month: emu.memory.readU16(ptr + 2),
      dow: emu.memory.readU16(ptr + 4),
      day: emu.memory.readU16(ptr + 6),
      hour: emu.memory.readU16(ptr + 8),
      min: emu.memory.readU16(ptr + 10),
      sec: emu.memory.readU16(ptr + 12),
    };
  }

  /** Format a date string using Win32 date picture format (d, dd, ddd, dddd, M, MM, MMM, MMMM, y, yy, yyyy) */
  function formatDatePicture(fmt: string, st: { year: number; month: number; dow: number; day: number }, preset: import('../../../regional-settings').LocalePreset): string {
    let result = '';
    let i = 0;
    while (i < fmt.length) {
      const ch = fmt[i];
      if (ch === "'") {
        // Quoted literal
        i++;
        while (i < fmt.length && fmt[i] !== "'") { result += fmt[i]; i++; }
        i++; // skip closing quote
      } else if (ch === 'd') {
        let count = 0;
        while (i < fmt.length && fmt[i] === 'd') { count++; i++; }
        if (count === 1) result += String(st.day);
        else if (count === 2) result += String(st.day).padStart(2, '0');
        else if (count === 3) {
          // ddd = abbreviated day name; dow: 0=Sun in JS Date, but SYSTEMTIME also 0=Sun
          const idx = st.dow === 0 ? 6 : st.dow - 1; // convert to Mon=0..Sun=6
          result += preset.dayAbbr[idx];
        } else {
          const idx = st.dow === 0 ? 6 : st.dow - 1;
          result += preset.dayNames[idx];
        }
      } else if (ch === 'M') {
        let count = 0;
        while (i < fmt.length && fmt[i] === 'M') { count++; i++; }
        if (count === 1) result += String(st.month);
        else if (count === 2) result += String(st.month).padStart(2, '0');
        else if (count === 3) result += preset.monthAbbr[st.month - 1];
        else result += preset.monthNames[st.month - 1];
      } else if (ch === 'y') {
        let count = 0;
        while (i < fmt.length && fmt[i] === 'y') { count++; i++; }
        if (count <= 2) result += String(st.year % 100).padStart(2, '0');
        else result += String(st.year);
      } else {
        result += ch;
        i++;
      }
    }
    return result;
  }

  /** Format a time string using Win32 time picture format (h, hh, H, HH, m, mm, s, ss, t, tt) */
  function formatTimePicture(fmt: string, st: { hour: number; min: number; sec: number }, preset: import('../../../regional-settings').LocalePreset, flags: number): string {
    let result = '';
    let i = 0;
    const force24 = !!(flags & TIME_FORCE24HOURFORMAT);
    while (i < fmt.length) {
      const ch = fmt[i];
      if (ch === "'") {
        i++;
        while (i < fmt.length && fmt[i] !== "'") { result += fmt[i]; i++; }
        i++;
      } else if (ch === 'h') {
        let count = 0;
        while (i < fmt.length && fmt[i] === 'h') { count++; i++; }
        if (force24) {
          result += count >= 2 ? String(st.hour).padStart(2, '0') : String(st.hour);
        } else {
          const h12 = st.hour % 12 || 12;
          result += count >= 2 ? String(h12).padStart(2, '0') : String(h12);
        }
      } else if (ch === 'H') {
        let count = 0;
        while (i < fmt.length && fmt[i] === 'H') { count++; i++; }
        result += count >= 2 ? String(st.hour).padStart(2, '0') : String(st.hour);
      } else if (ch === 'm') {
        let count = 0;
        while (i < fmt.length && fmt[i] === 'm') { count++; i++; }
        result += count >= 2 ? String(st.min).padStart(2, '0') : String(st.min);
      } else if (ch === 's') {
        let count = 0;
        while (i < fmt.length && fmt[i] === 's') { count++; i++; }
        if (!(flags & TIME_NOSECONDS)) {
          result += count >= 2 ? String(st.sec).padStart(2, '0') : String(st.sec);
        }
      } else if (ch === 't') {
        let count = 0;
        while (i < fmt.length && fmt[i] === 't') { count++; i++; }
        if (!force24) {
          const marker = st.hour < 12 ? preset.am : preset.pm;
          result += count >= 2 ? marker : marker.charAt(0);
        }
      } else {
        // Handle ':' preceding or following seconds when TIME_NOSECONDS
        if (ch === ':' && (flags & TIME_NOSECONDS) && i + 1 < fmt.length && fmt[i + 1] === 's') {
          i++; // skip the colon, the 's' handler will skip itself
        } else {
          result += ch;
          i++;
        }
      }
    }
    return result;
  }

  // GetDateFormatW(LCID, DWORD dwFlags, SYSTEMTIME*, LPCWSTR lpFormat, LPWSTR, int)
  kernel32.register('GetDateFormatW', 6, () => {
    const lcid = emu.readArg(0);
    const dwFlags = emu.readArg(1);
    const lpDate = emu.readArg(2);
    const lpFormat = emu.readArg(3);
    const lpBuf = emu.readArg(4);
    const cchBuf = emu.readArg(5);

    const dfwPreset = localePreset(emu, lcid);
    const st = readSystemTime(lpDate);

    let fmt: string;
    if (lpFormat) {
      fmt = emu.memory.readUTF16String(lpFormat);
    } else if (dwFlags & DATE_LONGDATE) {
      fmt = dfwPreset.longDate;
    } else {
      fmt = dfwPreset.shortDate;
    }

    const result = formatDatePicture(fmt, st, dfwPreset);

    if (cchBuf === 0) return result.length + 1;
    if (lpBuf && cchBuf > 0) {
      const toWrite = result.substring(0, cchBuf - 1);
      for (let j = 0; j < toWrite.length; j++) {
        emu.memory.writeU16(lpBuf + j * 2, toWrite.charCodeAt(j));
      }
      emu.memory.writeU16(lpBuf + toWrite.length * 2, 0);
    }
    return result.length + 1;
  });

  // GetTimeFormatW(LCID, DWORD dwFlags, SYSTEMTIME*, LPCWSTR lpFormat, LPWSTR, int)
  kernel32.register('GetTimeFormatW', 6, () => {
    const lcid = emu.readArg(0);
    const dwFlags = emu.readArg(1);
    const lpTime = emu.readArg(2);
    const lpFormat = emu.readArg(3);
    const lpBuf = emu.readArg(4);
    const cchBuf = emu.readArg(5);

    const tfwPreset = localePreset(emu, lcid);
    const st = readSystemTime(lpTime);

    let fmt: string;
    if (lpFormat) {
      fmt = emu.memory.readUTF16String(lpFormat);
    } else {
      fmt = tfwPreset.timeFormat;
    }

    const result = formatTimePicture(fmt, st, tfwPreset, dwFlags);

    if (cchBuf === 0) return result.length + 1;
    if (lpBuf && cchBuf > 0) {
      const toWrite = result.substring(0, cchBuf - 1);
      for (let j = 0; j < toWrite.length; j++) {
        emu.memory.writeU16(lpBuf + j * 2, toWrite.charCodeAt(j));
      }
      emu.memory.writeU16(lpBuf + toWrite.length * 2, 0);
    }
    return result.length + 1;
  });
  kernel32.register('FoldStringW', 5, () => 0);

  // EnumSystemLocalesW: return TRUE without calling callback
  // CRT uses this to build locale tables; empty table still works
  kernel32.register('EnumSystemLocalesW', 2, () => 1);

  // IsValidLocale: return TRUE for any locale
  kernel32.register('IsValidLocale', 2, () => {
    return 1; // TRUE — locale is valid
  });

  // GetUserDefaultUILanguage / GetSystemDefaultUILanguage: return configured locale
  kernel32.register('GetUserDefaultUILanguage', 0, () => emu.configuredLcid & 0xFFFF);
  kernel32.register('GetSystemDefaultUILanguage', 0, () => emu.configuredLcid & 0xFFFF);

  // SetThreadUILanguage: return the language passed in
  kernel32.register('SetThreadUILanguage', 1, () => {
    return emu.readArg(0) || 0x0409;
  });

  // GetCPInfoExW: fill CPINFOEXW struct
  kernel32.register('GetCPInfoExW', 3, () => {
    const codePage = emu.readArg(0);
    const _flags = emu.readArg(1);
    const lpCPInfoEx = emu.readArg(2);
    if (lpCPInfoEx) {
      emu.memory.writeU32(lpCPInfoEx, 1); // MaxCharSize
      emu.memory.writeU8(lpCPInfoEx + 4, 0x3F); // DefaultChar[0] = '?'
      emu.memory.writeU8(lpCPInfoEx + 5, 0);     // DefaultChar[1]
      // LeadByte[12] = all zeros (no lead bytes)
      for (let i = 0; i < 12; i++) emu.memory.writeU8(lpCPInfoEx + 6 + i, 0);
      // UnicodeDefaultChar
      emu.memory.writeU16(lpCPInfoEx + 18, 0x003F);
      // CodePage
      emu.memory.writeU32(lpCPInfoEx + 20, codePage);
      // CodePageName — empty string
      emu.memory.writeU16(lpCPInfoEx + 24, 0);
    }
    return 1;
  });

  // EnumSystemCodePagesW: just return TRUE without calling callback
  kernel32.register('EnumSystemCodePagesW', 2, () => 1);

  // MulDiv(a, b, c) = (a * b) / c with 64-bit intermediate
  kernel32.register('MulDiv', 3, () => {
    const a = emu.readArg(0) | 0;
    const b = emu.readArg(1) | 0;
    const c = emu.readArg(2) | 0;
    if (c === 0) return -1;
    const result = Number(BigInt(a) * BigInt(b) / BigInt(c));
    return result | 0;
  });

  kernel32.register('GetStringTypeExW', 5, () => {
    const _locale = emu.readArg(0);
    const dwInfoType = emu.readArg(1);
    const lpSrcStr = emu.readArg(2);
    const cchSrc = emu.readArg(3) | 0;
    const lpCharType = emu.readArg(4);
    // Same logic as GetStringTypeW
    let len = cchSrc;
    if (len < 0) {
      len = 0;
      while (emu.memory.readU16(lpSrcStr + len * 2) !== 0) len++;
      len++;
    }
    for (let i = 0; i < len; i++) {
      const ch = emu.memory.readU16(lpSrcStr + i * 2);
      let flags = 0;
      if (dwInfoType === CT_CTYPE1) {
        if (ch >= 0x41 && ch <= 0x5A) flags |= C1_UPPER | C1_ALPHA | C1_DEFINED;
        else if (ch >= 0x61 && ch <= 0x7A) flags |= C1_LOWER | C1_ALPHA | C1_DEFINED;
        else if (ch >= 0x30 && ch <= 0x39) flags |= C1_DIGIT | C1_XDIGIT | C1_DEFINED;
        else if (ch === 0x20) flags |= C1_SPACE | C1_BLANK | C1_DEFINED;
        else if (ch === 0x09) flags |= C1_SPACE | C1_BLANK | C1_CNTRL | C1_DEFINED;
        else if (ch >= 0x0A && ch <= 0x0D) flags |= C1_SPACE | C1_CNTRL | C1_DEFINED;
        else if (ch < 0x20 || ch === 0x7F) flags |= C1_CNTRL | C1_DEFINED;
        else if (ch >= 0x21 && ch <= 0x2F) flags |= C1_PUNCT | C1_DEFINED;
        else if (ch >= 0x3A && ch <= 0x40) flags |= C1_PUNCT | C1_DEFINED;
        else if (ch >= 0x5B && ch <= 0x60) flags |= C1_PUNCT | C1_DEFINED;
        else if (ch >= 0x7B && ch <= 0x7E) flags |= C1_PUNCT | C1_DEFINED;
        else if (ch > 0x7F) flags |= C1_DEFINED;
        if ((ch >= 0x41 && ch <= 0x46) || (ch >= 0x61 && ch <= 0x66)) flags |= C1_XDIGIT;
      }
      emu.memory.writeU16(lpCharType + i * 2, flags);
    }
    return 1;
  });

  // EnumSystemLocalesA(LOCALE_ENUMPROCA, DWORD) — return TRUE without calling callback
  kernel32.register('EnumSystemLocalesA', 2, () => 1);

  // EnumCalendarInfoA(CALINFO_ENUMPROCA, LCID, CALID, CALTYPE) — stub, return TRUE
  kernel32.register('EnumCalendarInfoA', 4, () => 1);

  // GetDateFormatA(LCID, DWORD, SYSTEMTIME*, LPCSTR lpFormat, LPSTR, int)
  kernel32.register('GetDateFormatA', 6, () => {
    const lcid = emu.readArg(0);
    const dwFlags = emu.readArg(1);
    const lpDate = emu.readArg(2);
    const lpFormat = emu.readArg(3);
    const lpBuf = emu.readArg(4);
    const cchBuf = emu.readArg(5);

    const dfaPreset = localePreset(emu, lcid);
    const st = readSystemTime(lpDate);

    let fmt: string;
    if (lpFormat) {
      fmt = emu.memory.readCString(lpFormat);
    } else if (dwFlags & DATE_LONGDATE) {
      fmt = dfaPreset.longDate;
    } else {
      fmt = dfaPreset.shortDate;
    }

    const result = formatDatePicture(fmt, st, dfaPreset);

    if (cchBuf !== 0) emu.memory.writeAnsi(lpBuf, result, cchBuf);
    return ansiLength(result) + 1;
  });

  // GetTimeFormatA(LCID, DWORD, SYSTEMTIME*, LPCSTR lpFormat, LPSTR, int)
  kernel32.register('GetTimeFormatA', 6, () => {
    const lcid = emu.readArg(0);
    const dwFlags = emu.readArg(1);
    const lpTime = emu.readArg(2);
    const lpFormat = emu.readArg(3);
    const lpBuf = emu.readArg(4);
    const cchBuf = emu.readArg(5);

    const tfaPreset = localePreset(emu, lcid);
    const st = readSystemTime(lpTime);

    let fmt: string;
    if (lpFormat) {
      fmt = emu.memory.readCString(lpFormat);
    } else {
      fmt = tfaPreset.timeFormat;
    }

    const result = formatTimePicture(fmt, st, tfaPreset, dwFlags);

    if (cchBuf !== 0) emu.memory.writeAnsi(lpBuf, result, cchBuf);
    return ansiLength(result) + 1;
  });

  // EnumCalendarInfoW(lpCalInfoEnumProc, Locale, Calendar, CalType) → BOOL
  kernel32.register('EnumCalendarInfoW', 4, () => 0);

  // VerSetConditionMask(ULONGLONG conditionMask, DWORD typeMask, BYTE condition) → ULONGLONG
  // ULONGLONG = 2 DWORDs on stack, so 4 DWORDs total = stackBytes 16
  // Encodes condition (3 bits) into specific bit positions based on typeMask.
  kernel32.register('VerSetConditionMask', 4, () => {
    const condMaskLo = emu.readArg(0); // low 32 bits of existing mask
    const condMaskHi = emu.readArg(1); // high 32 bits of existing mask
    const typeMask = emu.readArg(2);
    const condition = emu.readArg(3) & 0x07;
    // Map typeMask to bit position: each VER_xxx type is a power of 2
    // VER_MINORVERSION=1, VER_MAJORVERSION=2, VER_BUILDNUMBER=4, ...
    // Shift = log2(typeMask) * 3
    if (typeMask === 0 || condition === 0) {
      emu.cpu.reg[2] = condMaskHi; // EDX = high
      return condMaskLo;
    }
    const shift = (Math.log2(typeMask & -typeMask) | 0) * 3;
    const result = (condMaskLo | (condition << shift)) >>> 0;
    emu.cpu.reg[2] = condMaskHi; // EDX = high (unchanged for low-bit masks)
    return result;
  });
}
