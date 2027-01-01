import type { LocalePreset } from '../../../regional-settings';
import { formatDatePicture, formatTimePicture } from '../kernel32/date-picture';
import { oleDateToMs } from './convert';
import type { Piece } from './format-number';

const DAY_MS = 86400000;
/** First week of the year: that of 1 January, the first with four days, the first full one */
const FIRST_FOUR_DAYS = 2, FIRST_FULL_WEEK = 3;
const SUNDAY = 1;

export interface Week { firstDay: number; firstWeek: number }

/** As the system calls of the date and time formats want it */
export function dateParts(date: number) {
  const at = new Date(oleDateToMs(date));
  return {
    year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, dow: at.getUTCDay(), day: at.getUTCDate(),
    hour: at.getUTCHours(), min: at.getUTCMinutes(), sec: at.getUTCSeconds(), yearDay: Math.floor((at.getTime() - Date.UTC(at.getUTCFullYear(), 0, 1)) / DAY_MS) + 1,
  };
}

export const shortDateText = (date: number, preset: LocalePreset): string => formatDatePicture(preset.shortDate, dateParts(date), preset);
export const longDateText = (date: number, preset: LocalePreset): string => formatDatePicture(preset.longDate, dateParts(date), preset);
export const timeText = (date: number, preset: LocalePreset): string => formatTimePicture(preset.timeFormat, dateParts(date), preset);
/** Date and time, each only when there is one */
export function generalDateText(date: number, preset: LocalePreset): string {
  const day = Math.trunc(date) ? shortDateText(date, preset) : '', time = date % 1 || !day ? timeText(date, preset) : '';
  return [day, time].filter(Boolean).join(' ');
}

/** 1 to 7, counted from the first day of the week */
const weekday = (dow: number, firstDay: number): number => (dow - ((firstDay || SUNDAY) - 1) + 7) % 7 + 1;

function weekOfYear(year: number, yearDay: number, dow: number, { firstDay, firstWeek }: Week): number {
  const newYear = weekday(((dow - (yearDay - 1)) % 7 + 7) % 7, firstDay), inFirst = 8 - newYear; // days of the year in the week of 1 January
  const counts = firstWeek === FIRST_FOUR_DAYS ? inFirst >= 4 : firstWeek === FIRST_FULL_WEEK ? inFirst === 7 : true;
  const week = Math.floor((yearDay + newYear - 2) / 7) + (counts ? 1 : 0);
  if (week) return week;
  const before = Date.UTC(year, 0, 0), last = new Date(before);
  return weekOfYear(last.getUTCFullYear(), Math.round((before - Date.UTC(last.getUTCFullYear(), 0, 1)) / DAY_MS) + 1, last.getUTCDay(), { firstDay, firstWeek });
}

const DATE_TOKEN = /am\/pm|ampm|a\/p|d{1,6}|m{1,4}|yyyy|yy?|hh?|nn?|ss?|ttttt|ww?|q|c|[/:]|[^]/gi;

export function fillDate(section: Piece[], date: number, preset: LocalePreset, week: Week): string {
  const parts = dateParts(date), two = (value: number) => String(value).padStart(2, '0');
  const tokens: Piece[] = [];
  for (let i = 0; i < section.length; i++) {
    if (section[i].literal) { tokens.push(section[i]); continue; }
    let run = '';
    while (i < section.length && !section[i].literal) run += section[i++].text;
    i--;
    for (const text of run.match(DATE_TOKEN) ?? []) tokens.push({ text, literal: false });
  }
  const halfDay = tokens.some(({ text, literal }) => !literal && /^(am\/pm|ampm|a\/p)$/i.test(text));
  const hour = halfDay ? parts.hour % 12 || 12 : parts.hour, morning = parts.hour < 12;
  const english = (pair: string) => pair.split('/')[morning ? 0 : 1];
  let afterHour = false;
  return tokens.map(({ text, literal }) => {
    if (literal) return text;
    const token = text.toLowerCase(), minutes = afterHour;
    if (/^[a-z]/.test(token)) afterHour = token === 'h' || token === 'hh';
    switch (token) {
      case '/': return preset.dateSep;
      case ':': return preset.timeSep;
      case 'c': return generalDateText(date, preset);
      case 'd': case 'dd': case 'ddd': case 'dddd': return formatDatePicture(token, parts, preset);
      case 'ddddd': return shortDateText(date, preset);
      case 'dddddd': return longDateText(date, preset);
      case 'w': return String(weekday(parts.dow, week.firstDay));
      case 'ww': return String(weekOfYear(parts.year, parts.yearDay, parts.dow, week));
      case 'm': return String(minutes ? parts.min : parts.month);
      case 'mm': return two(minutes ? parts.min : parts.month);
      case 'mmm': case 'mmmm': return formatDatePicture(token.toUpperCase(), parts, preset);
      case 'q': return String(Math.ceil(parts.month / 3));
      case 'y': return String(parts.yearDay);
      case 'yy': return two(parts.year % 100);
      case 'yyyy': return String(parts.year).padStart(4, '0');
      case 'h': return String(hour);
      case 'hh': return two(hour);
      case 'n': return String(parts.min);
      case 'nn': return two(parts.min);
      case 's': return String(parts.sec);
      case 'ss': return two(parts.sec);
      case 'ttttt': return timeText(date, preset);
      case 'am/pm': case 'a/p': return english(text);
      case 'ampm': return morning ? preset.am : preset.pm;
      default: return text;
    }
  }).join('');
}
