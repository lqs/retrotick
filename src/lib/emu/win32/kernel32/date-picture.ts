import type { LocalePreset } from '../../../regional-settings';

export const TIME_NOSECONDS = 0x00000002;
export const TIME_FORCE24HOURFORMAT = 0x00000008;

/** Format a date string using Win32 date picture format (d, dd, ddd, dddd, M, MM, MMM, MMMM, y, yy, yyyy) */
export function formatDatePicture(fmt: string, st: { year: number; month: number; dow: number; day: number }, preset: LocalePreset): string {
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
export function formatTimePicture(fmt: string, st: { hour: number; min: number; sec: number }, preset: LocalePreset, flags = 0): string {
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
