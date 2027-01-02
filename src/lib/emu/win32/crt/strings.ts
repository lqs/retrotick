import type { Emulator } from '../../emulator';

const LONG_MAX = 0x7FFFFFFF, LONG_MIN = -0x80000000, ULONG_MAX = 0xFFFFFFFF;

/** Functions of the C runtime that exist for strings of both kinds, and for whole numbers */
export function registerCrtStrings(emu: Emulator): void {
  const crt = emu.registerDll('MSVCRT.DLL'), { memory } = emu;
  const arg = (i: number) => emu.readArg(i);

  // --- numbers ---
  for (const name of ['abs', 'labs']) crt.register(name, 0, () => Math.abs(arg(0) | 0));
  /** div_t comes back in EAX and EDX */
  const divide = (): number => { emu.cpu.reg[2] = (arg(0) | 0) % (arg(1) | 0); return Math.trunc((arg(0) | 0) / (arg(1) | 0)); };
  for (const name of ['div', 'ldiv']) crt.register(name, 0, divide);
  crt.register('_rotl', 0, () => (arg(0) << (arg(1) & 31) | arg(0) >>> (32 - (arg(1) & 31) & 31)) >>> 0);
  crt.register('_rotr', 0, () => (arg(0) >>> (arg(1) & 31) | arg(0) << (32 - (arg(1) & 31) & 31)) >>> 0);
  crt.register('_lrotl', 0, () => (arg(0) << (arg(1) & 31) | arg(0) >>> (32 - (arg(1) & 31) & 31)) >>> 0);
  crt.register('_lrotr', 0, () => (arg(0) >>> (arg(1) & 31) | arg(0) << (32 - (arg(1) & 31) & 31)) >>> 0);
  crt.register('_swab', 0, () => {
    for (let i = 0; i + 1 < (arg(2) | 0); i += 2) {
      const [a, b] = [memory.readU8(arg(0) + i), memory.readU8(arg(0) + i + 1)];
      memory.writeU8(arg(1) + i, b);
      memory.writeU8(arg(1) + i + 1, a);
    }
    return 0;
  });

  /** One function for strings of bytes and one for strings of Unicode characters */
  const both = (narrowName: string, wideName: string, make: (s: Strings) => () => number) => {
    crt.register(narrowName, 0, make(narrow));
    crt.register(wideName, 0, make(wide));
  };
  interface Strings { size: number; read(at: number): string; get(at: number): number; put(at: number, value: number): void }
  const narrow: Strings = { size: 1, read: at => { let text = ''; for (let c = 0; (c = memory.readU8(at++));) text += String.fromCharCode(c); return text; }, get: at => memory.readU8(at), put: (at, value) => memory.writeU8(at, value) };
  const wide: Strings = { size: 2, read: at => memory.readUTF16String(at), get: at => memory.readU16(at), put: (at, value) => memory.writeU16(at, value) };
  const write = (s: Strings, at: number, text: string) => { for (let i = 0; i <= text.length; i++) s.put(at + i * s.size, i < text.length ? text.charCodeAt(i) : 0); };

  const number = (signed: boolean) => (s: Strings) => () => { // (string, end, base)
    const text = s.read(arg(0)), [lead, sign] = /^\s*([+-]?)/.exec(text)!;
    let base = arg(2), at = lead.length;
    const prefixed = /^0x[\da-f]/i.test(text.slice(at));
    if (!base) base = prefixed ? 16 : text[at] === '0' ? 8 : 10;
    if (base === 16 && prefixed) at += 2;
    const first = at;
    let value = 0;
    for (let digit = 0; at < text.length && (digit = parseInt(text[at], 36)) < base; at++) value = value * base + digit;
    if (arg(1)) memory.writeU32(arg(1), at === first ? arg(0) : arg(0) + at * s.size);
    if (!signed) return value > ULONG_MAX ? ULONG_MAX : (sign === '-' ? -value : value) >>> 0;
    return Math.min(LONG_MAX, Math.max(LONG_MIN, sign === '-' ? -value : value));
  };
  both('strtol', 'wcstol', number(true));
  both('strtoul', 'wcstoul', number(false));
  const toText = (signed: boolean) => (s: Strings) => () => { // (value, buffer, base)
    const base = arg(2);
    write(s, arg(1), (signed && base === 10 ? arg(0) | 0 : arg(0) >>> 0).toString(base));
    return arg(1);
  };
  both('_itoa', '_itow', toText(true));
  both('_ltoa', '_ltow', toText(true));
  both('_ultoa', '_ultow', toText(false));

  // Comparing as the locale does, without regard to where letters are in the code page
  const collator = new Intl.Collator(undefined), collatorNoCase = new Intl.Collator(undefined, { sensitivity: 'accent' });
  const text = (s: Strings, at: number) => (s === wide ? memory.readUTF16String(at) : memory.readCString(at));
  const collate = (rules: Intl.Collator, limited: boolean) => (s: Strings) => () => {
    const [a, b] = [text(s, arg(0)), text(s, arg(1))];
    return limited ? rules.compare(a.slice(0, arg(2)), b.slice(0, arg(2))) : rules.compare(a, b);
  };
  both('strcoll', 'wcscoll', collate(collator, false));
  both('_stricoll', '_wcsicoll', collate(collatorNoCase, false));
  both('_strncoll', '_wcsncoll', collate(collator, true));
  both('_strnicoll', '_wcsnicoll', collate(collatorNoCase, true));
  both('strxfrm', 'wcsxfrm', s => () => { // (to, from, count)
    const from = s.read(arg(1));
    if (arg(0) && from.length < arg(2)) write(s, arg(0), from);
    return from.length;
  });

  both('strstr', 'wcsstr', s => () => {
    const at = s.read(arg(0)).indexOf(s.read(arg(1)));
    return at < 0 ? 0 : arg(0) + at * s.size;
  });
  const changeEach = (change: (c: number) => number) => (s: Strings) => () => {
    for (let at = arg(0), c = 0; (c = s.get(at)); at += s.size) s.put(at, change(c));
    return arg(0);
  };
  const lowerLatin = (c: number) => (c >= 0x41 && c <= 0x5A ? c + 0x20 : c);
  crt.register('_wcslwr', 0, () => changeEach(c => (c < 0x80 ? lowerLatin(c) : String.fromCharCode(c).toLowerCase().charCodeAt(0)))(wide)());
  both('_strset', '_wcsset', s => () => changeEach(() => arg(1))(s)());
  both('_strnset', '_wcsnset', s => () => {
    for (let i = 0; i < arg(2) && s.get(arg(0) + i * s.size); i++) s.put(arg(0) + i * s.size, arg(1));
    return arg(0);
  });
  // A block of the heap never grows where it is
  crt.register('_expand', 0, () => (arg(1) <= emu.heapSize(arg(0)) ? arg(0) : 0));
}
