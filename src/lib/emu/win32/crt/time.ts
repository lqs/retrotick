import type { Emulator } from '../../emulator';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY = 86400000, ASCTIME_SIZE = 26;

/** struct tm: seconds, minutes, hours, day, month, year - 1900, weekday, day of the year, daylight saving */
type Time = [number, number, number, number, number, number, number, number, number];

const two = (n: number): string => String(n).padStart(2, '0');
const dayOfYear = (year: number, month: number, day: number): number => Math.round((Date.UTC(year, month, day) - Date.UTC(year, 0, 1)) / DAY);

function parts(date: Date, utc: boolean): Time {
  const [s, m, h, d, month, y, weekday] = utc
    ? [date.getUTCSeconds(), date.getUTCMinutes(), date.getUTCHours(), date.getUTCDate(), date.getUTCMonth(), date.getUTCFullYear(), date.getUTCDay()]
    : [date.getSeconds(), date.getMinutes(), date.getHours(), date.getDate(), date.getMonth(), date.getFullYear(), date.getDay()];
  const winter = Math.max(new Date(y, 0, 1).getTimezoneOffset(), new Date(y, 6, 1).getTimezoneOffset());
  return [s, m, h, d, month, y - 1900, weekday, dayOfYear(y, month, d), !utc && date.getTimezoneOffset() < winter ? 1 : 0];
}

const asctime = ([s, m, h, d, month, y, weekday]: Time): string =>
  `${DAYS[weekday]?.slice(0, 3)} ${MONTHS[month]?.slice(0, 3)} ${two(d)} ${two(h)}:${two(m)}:${two(s)} ${y + 1900}\n`;

function format(pattern: string, [s, m, h, d, month, y, weekday, yearDay]: Time): string {
  const date = `${two(month + 1)}/${two(d)}/${two(y % 100)}`, time = `${two(h)}:${two(m)}:${two(s)}`;
  const values: Record<string, string> = {
    a: DAYS[weekday]?.slice(0, 3), A: DAYS[weekday], b: MONTHS[month]?.slice(0, 3), B: MONTHS[month], c: `${date} ${time}`,
    d: two(d), H: two(h), I: two(h % 12 || 12), j: String(yearDay + 1).padStart(3, '0'), m: two(month + 1), M: two(m),
    p: h < 12 ? 'AM' : 'PM', S: two(s), U: two(Math.floor((yearDay + 7 - weekday) / 7)), w: String(weekday),
    W: two(Math.floor((yearDay + 7 - (weekday + 6) % 7) / 7)), x: date, X: time, y: two(y % 100), Y: String(y + 1900), z: '', Z: '', '%': '%',
  };
  return pattern.replace(/%#?(.)/gs, (_, c: string) => values[c] ?? '');
}

/** Date and time functions of the C runtime */
export function registerCrtTime(emu: Emulator): void {
  const crt = emu.registerDll('MSVCRT.DLL'), { memory } = emu;
  const result = emu.allocHeap(36), line = emu.allocHeap(ASCTIME_SIZE), started = Date.now();
  const read = (at: number): Time => Array.from({ length: 9 }, (_, i) => memory.readU32(at + i * 4) | 0) as Time;
  const write = (at: number, time: Time): number => { time.forEach((value, i) => memory.writeU32(at + i * 4, value)); return at; };
  const dateAt = (at: number): Date => new Date((memory.readU32(at) | 0) * 1000);

  const offset = Math.max(new Date(2001, 0, 1).getTimezoneOffset(), new Date(2001, 6, 1).getTimezoneOffset());
  const variables = emu.allocHeap(16);
  memory.writeU32(variables, offset * 60);
  memory.writeU32(variables + 4, Number(new Date(2001, 0, 1).getTimezoneOffset() !== new Date(2001, 6, 1).getTimezoneOffset()));
  const zoneName = emu.allocHeap(4);
  memory.writeCString(zoneName, '');
  memory.writeU32(variables + 8, zoneName);
  memory.writeU32(variables + 12, zoneName);
  ['_timezone', '_daylight', '_tzname'].forEach((name, i) => {
    emu.crtData.set(name, variables + i * 4);
    crt.register(`__p_${name}`, 0, () => variables + i * 4);
  });
  crt.register('_tzset', 0, () => 0);

  crt.register('gmtime', 0, () => write(result, parts(dateAt(emu.readArg(0)), true)));
  crt.register('localtime', 0, () => write(result, parts(dateAt(emu.readArg(0)), false)));
  crt.register('mktime', 0, () => { // also corrects the values it is given
    const at = emu.readArg(0), [s, m, h, d, month, y] = read(at);
    const date = new Date(y + 1900, month, d, h, m, s);
    if (Number.isNaN(date.getTime()) || date.getTime() < 0) return -1;
    write(at, parts(date, false));
    return Math.floor(date.getTime() / 1000);
  });
  crt.register('asctime', 0, () => { memory.writeCString(line, asctime(read(emu.readArg(0))).slice(0, ASCTIME_SIZE - 1)); return line; });
  crt.register('ctime', 0, () => { memory.writeCString(line, asctime(parts(dateAt(emu.readArg(0)), false))); return line; });
  crt.register('difftime', 0, () => { emu.cpu.fpuPushVal((emu.readArg(0) | 0) - (emu.readArg(1) | 0)); return 0; });
  crt.register('clock', 0, () => Date.now() - started);
  for (const wide of [false, true]) {
    const store = (at: number, text: string) => { if (wide) memory.writeUTF16String(at, text); else memory.writeCString(at, text); };
    crt.register(wide ? 'wcsftime' : 'strftime', 0, () => { // (buffer, size, format, time)
      const pattern = emu.readArg(2), text = format(wide ? memory.readUTF16String(pattern) : memory.readCString(pattern), read(emu.readArg(3)));
      if (text.length >= emu.readArg(1)) return 0;
      store(emu.readArg(0), text);
      return text.length;
    });
    crt.register(wide ? '_wstrdate' : '_strdate', 0, () => { store(emu.readArg(0), format('%x', parts(new Date(), false))); return emu.readArg(0); });
    crt.register(wide ? '_wstrtime' : '_strtime', 0, () => { store(emu.readArg(0), format('%X', parts(new Date(), false))); return emu.readArg(0); });
  }
}
