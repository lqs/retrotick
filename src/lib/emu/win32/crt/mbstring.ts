import type { Emulator } from '../../emulator';
import { isLeadByte } from '../../memory';

const _MBC_SINGLE = 0, _MBC_LEAD = 1, _MBC_TRAIL = 2, _MBC_ILLEGAL = -1;
/** Bits of the table that `_mbctype` is */
const _M1 = 4, _M2 = 8;
const NLSCMPERROR = 0x7FFFFFFF;

/** Strings in the ANSI code page, where a character has one byte or two; they are not changed to Unicode on the way */
export function registerCrtMbstring(emu: Emulator): void {
  const crt = emu.registerDll('MSVCRT.DLL'), { memory } = emu;
  const arg = (i: number) => emu.readArg(i);
  const width = (at: number): number => (isLeadByte(memory.readU8(at)) && memory.readU8(at + 1) ? 2 : 1);
  /** The character at an address; 0 at the end of the string */
  const at = (address: number): number => (width(address) === 2 ? memory.readU8(address) << 8 | memory.readU8(address + 1) : memory.readU8(address));
  const isLatin = (c: number, first: number) => c >= first && c < first + 26;
  const lower = (c: number) => (isLatin(c, 0x41) ? c + 0x20 : c), upper = (c: number) => (isLatin(c, 0x61) ? c - 0x20 : c), same = (c: number) => c;
  const put = (address: number, c: number): number => {
    if (c > 0xFF) { memory.writeU8(address, c >> 8); memory.writeU8(address + 1, c & 0xFF); return 2; }
    memory.writeU8(address, c);
    return 1;
  };
  const endOf = (address: number): number => { while (memory.readU8(address)) address++; return address; };
  /** Addresses of the characters of a string */
  function* each(from: number, count = Infinity) {
    for (let address = from; count > 0 && memory.readU8(address); address += width(address), count--) yield address;
  }
  const sizeOf = (c: number) => (c > 0xFF ? 2 : 1);

  // --- comparing; the limit counts characters or bytes ---
  const compare = (a: number, b: number, change: (c: number) => number, limit = Infinity, inBytes = false): number => {
    for (let left = limit; left > 0;) {
      const x = change(at(a)), y = change(at(b));
      if (x !== y) return x < y ? -1 : 1;
      if (!x) return 0;
      left -= inBytes ? sizeOf(x) : 1;
      a += width(a);
      b += width(b);
    }
    return 0;
  };
  for (const [suffix, change] of [['cmp', same], ['icmp', lower], ['coll', same], ['icoll', lower]] as const) {
    crt.register(`_mbs${suffix}`, 0, () => compare(arg(0), arg(1), change));
    crt.register(`_mbsn${suffix}`, 0, () => ((arg(2) | 0) < 0 ? NLSCMPERROR : compare(arg(0), arg(1), change, arg(2))));
    crt.register(`_mbsnb${suffix}`, 0, () => ((arg(2) | 0) < 0 ? NLSCMPERROR : compare(arg(0), arg(1), change, arg(2), true)));
  }

  // --- searching ---
  const find = (wanted: (c: number) => boolean) => { for (const address of each(arg(0))) if (wanted(at(address))) return address; return 0; };
  const members = (address: number) => new Set([...each(address)].map(at));
  crt.register('_mbschr', 0, () => { const c = arg(1); return c ? find(x => x === c) : endOf(arg(0)); });
  crt.register('_mbsrchr', 0, () => {
    const c = arg(1);
    if (!c) return endOf(arg(0));
    return [...each(arg(0))].reverse().find(address => at(address) === c) ?? 0;
  });
  crt.register('_mbspbrk', 0, () => { const set = members(arg(1)); return find(c => set.has(c)); });
  crt.register('_mbsspnp', 0, () => { const set = members(arg(1)); return find(c => !set.has(c)); });
  crt.register('_mbscspn', 0, () => { const set = members(arg(1)); return (find(c => set.has(c)) || endOf(arg(0))) - arg(0); });
  crt.register('_mbsspn', 0, () => { const set = members(arg(1)); return (find(c => !set.has(c)) || endOf(arg(0))) - arg(0); });
  crt.register('_mbsstr', 0, () => {
    const wanted = endOf(arg(1)) - arg(1);
    if (!wanted) return arg(0);
    for (const address of each(arg(0))) {
      let i = 0;
      while (i < wanted && memory.readU8(address + i) === memory.readU8(arg(1) + i)) i++;
      if (i === wanted) return address;
    }
    return 0;
  });
  let token = 0;
  crt.register('_mbstok', 0, () => {
    const set = members(arg(1));
    let from = arg(0) || token;
    while (from && set.has(at(from)) && at(from)) from += width(from);
    if (!from || !at(from)) { token = 0; return 0; }
    let end = from;
    while (at(end) && !set.has(at(end))) end += width(end);
    token = at(end) ? end + width(end) : 0;
    if (at(end)) for (let i = width(end) - 1; i >= 0; i--) memory.writeU8(end + i, 0);
    return from;
  });

  // --- walking and counting ---
  const previous = (start: number, current: number): number => {
    let before = 0;
    for (let address = start; address < current; address += width(address)) before = address;
    return before;
  };
  const forward = (address: number, count: number): number => { for (; count > 0 && memory.readU8(address); count--) address += width(address); return address; };
  crt.register('_mbsinc', 0, () => arg(0) + width(arg(0)));
  crt.register('_mbsdec', 0, () => (arg(0) >= arg(1) ? 0 : previous(arg(0), arg(1)))); // (start, current)
  crt.register('_mbsninc', 0, () => (arg(0) ? forward(arg(0), arg(1)) : 0));
  crt.register('_mbsnextc', 0, () => at(arg(0)));
  crt.register('_mbclen', 0, () => width(arg(0)));
  crt.register('mblen', 0, () => (!arg(0) || !memory.readU8(arg(0)) ? 0 : width(arg(0)) > arg(1) ? -1 : width(arg(0))));
  crt.register('_mbslen', 0, () => [...each(arg(0))].length);
  crt.register('_mbstrlen', 0, () => [...each(arg(0))].length);
  crt.register('_mbsnbcnt', 0, () => forward(arg(0), arg(1)) - arg(0)); // bytes in so many characters
  crt.register('_mbsnccnt', 0, () => { // characters in so many bytes
    let count = 0;
    for (const address of each(arg(0))) { if (address + width(address) > arg(0) + arg(1)) break; count++; }
    return count;
  });

  // --- changing ---
  const copy = (to: number, from: number, limit: number, inBytes: boolean): number => {
    let left = limit, out = to;
    for (const address of each(from)) {
      const size = width(address), cost = inBytes ? size : 1;
      if (cost > left) break;
      out += put(out, at(address));
      left -= cost;
    }
    return out;
  };
  const byteCopy = (to: number, from: number) => { let i = 0; do memory.writeU8(to + i, memory.readU8(from + i)); while (memory.readU8(from + i++)); };
  crt.register('_mbscpy', 0, () => { byteCopy(arg(0), arg(1)); return arg(0); });
  crt.register('_mbscat', 0, () => { byteCopy(endOf(arg(0)), arg(1)); return arg(0); });
  for (const [name, inBytes] of [['_mbsncpy', false], ['_mbsnbcpy', true]] as const) {
    crt.register(name, 0, () => { // the rest is filled with zeros
      const limit = arg(2), end = copy(arg(0), arg(1), limit, inBytes), used = inBytes ? end - arg(0) : [...each(arg(1), limit)].length;
      memory.fill(end, limit - used, 0);
      return arg(0);
    });
  }
  for (const [name, inBytes] of [['_mbsncat', false], ['_mbsnbcat', true]] as const) {
    crt.register(name, 0, () => { memory.writeU8(copy(endOf(arg(0)), arg(1), arg(2), inBytes), 0); return arg(0); });
  }
  const changeAll = (change: (c: number) => number) => () => { for (const address of each(arg(0))) if (width(address) === 1) memory.writeU8(address, change(at(address))); return arg(0); };
  crt.register('_mbslwr', 0, changeAll(lower));
  crt.register('_mbsupr', 0, changeAll(upper));
  crt.register('_mbsrev', 0, () => {
    const characters = [...each(arg(0))].map(at).reverse();
    characters.reduce((address, c) => address + put(address, c), arg(0));
    return arg(0);
  });
  crt.register('_mbsset', 0, () => {
    const end = endOf(arg(0)), c = arg(1);
    let address = arg(0);
    while (address + sizeOf(c) <= end) address += put(address, c);
    while (address < end) memory.writeU8(address++, 0x20);
    return arg(0);
  });
  crt.register('_mbsdup', 0, () => {
    const to = emu.allocHeap(endOf(arg(0)) - arg(0) + 1);
    byteCopy(to, arg(0));
    return to;
  });
  crt.register('_mbccpy', 0, () => { put(arg(0), at(arg(1))); return 0; });

  // --- kinds of characters ---
  const ascii = (test: RegExp) => () => (arg(0) < 0x80 && test.test(String.fromCharCode(arg(0))) ? 1 : 0);
  const isTrail = (byte: number) => byte >= 0x40 && byte !== 0x7F && byte < 0xFF;
  const isDouble = (c: number) => c > 0xFF && isLeadByte(c >> 8) && isTrail(c & 0xFF);
  for (const [name, test] of Object.entries({ space: /\s/, digit: /\d/, alpha: /[a-z]/i, alnum: /[a-z\d]/i, upper: /[A-Z]/, lower: /[a-z]/, punct: /[!-/:-@[-`{-~]/, print: /[ -~]/, graph: /[!-~]/ })) {
    const narrow = ascii(test), includesDouble = ['alpha', 'alnum', 'print', 'graph'].includes(name);
    crt.register(`_ismbc${name}`, 0, () => (narrow() || (includesDouble && isDouble(arg(0))) ? 1 : 0));
  }
  crt.register('_ismbclegal', 0, () => (isDouble(arg(0)) ? 1 : 0));
  crt.register('_ismbblead', 0, () => (isLeadByte(arg(0) & 0xFF) ? _M1 : 0));
  crt.register('_ismbbtrail', 0, () => (isTrail(arg(0) & 0xFF) ? _M2 : 0));
  crt.register('_mbctolower', 0, () => lower(arg(0)));
  crt.register('_mbctoupper', 0, () => upper(arg(0)));
  crt.register('_mbbtype', 0, () => { // (byte, type of the byte before)
    const byte = arg(0) & 0xFF;
    if (arg(1) === _MBC_LEAD) return isTrail(byte) ? _MBC_TRAIL : _MBC_ILLEGAL;
    return isLeadByte(byte) ? _MBC_LEAD : byte < 0x20 || byte === 0x7F || byte === 0xFF ? _MBC_ILLEGAL : _MBC_SINGLE;
  });
  crt.register('_mbsbtype', 0, () => { // (string, offset in bytes)
    const wanted = arg(0) + arg(1);
    for (let address = arg(0); address <= wanted; address += width(address)) {
      if (!memory.readU8(address)) return _MBC_ILLEGAL;
      if (width(address) === 2 && wanted <= address + 1) return wanted === address ? _MBC_LEAD : _MBC_TRAIL;
    }
    return _MBC_SINGLE;
  });
  crt.register('_setmbcp', 0, () => 0);
  const table = emu.allocHeap(257); // for the characters -1 to 255
  for (let byte = 0; byte < 256; byte++) memory.writeU8(table + 1 + byte, (isLeadByte(byte) ? _M1 : 0) | (isLeadByte(0x81) && isTrail(byte) ? _M2 : 0));
  emu.crtData.set('_mbctype', table);
  crt.register('__p__mbctype', 0, () => table);
}
