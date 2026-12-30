import type { Emulator } from '../../emulator';

const UPPER = 0x01, LOWER = 0x02, DIGIT = 0x04, SPACE = 0x08, PUNCT = 0x10, CONTROL = 0x20, BLANK = 0x40, HEX = 0x80;
/** Longest number that _ecvt and _fcvt give out */
const CVT_SIZE = 350;

function charType(c: number): number {
  const char = String.fromCharCode(c);
  if (c === 0x20) return SPACE | BLANK;
  if (c < 0x20 || c === 0x7F) return CONTROL | (c >= 9 && c <= 13 ? SPACE : 0);
  if (/[0-9]/.test(char)) return DIGIT | HEX;
  if (/[A-Z]/.test(char)) return UPPER | (char <= 'F' ? HEX : 0);
  if (/[a-z]/.test(char)) return LOWER | (char <= 'f' ? HEX : 0);
  return c < 0x7F ? PUNCT : 0;
}

/** Functions of the C runtime for strings, numbers and tables */
export function registerCrtMisc(emu: Emulator): void {
  const crt = emu.registerDll('MSVCRT.DLL'), { memory, cpu } = emu;
  const view = new DataView(new ArrayBuffer(8));
  const readDouble = (arg: number): number => {
    view.setUint32(0, emu.readArg(arg), true);
    view.setUint32(4, emu.readArg(arg + 1), true);
    return view.getFloat64(0, true);
  };
  const writeDouble = (at: number, value: number) => {
    view.setFloat64(0, value, true);
    memory.writeU32(at, view.getUint32(0, true));
    memory.writeU32(at + 4, view.getUint32(4, true));
  };

  // --- data that programs read directly ---
  // Types of the characters -1 to 255
  const types = emu.allocHeap(257 * 2), typesFrom0 = emu.allocHeap(4), longestChar = emu.allocHeap(4);
  memory.writeU16(types, 0);
  for (let c = 0; c < 256; c++) memory.writeU16(types + 2 + c * 2, charType(c));
  memory.writeU32(typesFrom0, types + 2);
  memory.writeU32(longestChar, 1);
  emu.crtData.set('_ctype', types);
  emu.crtData.set('_pctype', typesFrom0);
  emu.crtData.set('_pwctype', typesFrom0);
  emu.crtData.set('__mb_cur_max', longestChar);
  crt.register('__p__pctype', 0, () => typesFrom0);
  crt.register('__p___mb_cur_max', 0, () => longestChar);
  const doserrno = emu.allocHeap(4), wideEnvironment = emu.allocHeap(8);
  memory.writeU32(doserrno, 0);
  memory.writeU32(wideEnvironment, wideEnvironment + 4);
  memory.writeU32(wideEnvironment + 4, 0);
  crt.register('__doserrno', 0, () => doserrno);
  crt.register('__p__wenviron', 0, () => wideEnvironment);

  // --- numbers ---
  // Arguments on the FPU stack, the last one on top
  const pop = (): number => { const value = cpu.fpuReadST0(); cpu.fpuDoPop(); return value; };
  const onStack = (name: string, fn: (x: number) => number) => crt.register(name, 0, () => { cpu.fpuPushVal(fn(pop())); return 0; });
  const onStack2 = (name: string, fn: (x: number, y: number) => number) =>
    crt.register(name, 0, () => { const y = pop(), x = pop(); cpu.fpuPushVal(fn(x, y)); return 0; });
  for (const name of ['exp', 'log', 'log10', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'sqrt'] as const) {
    onStack(`_CI${name}`, Math[name]);
  }
  onStack2('_CIpow', Math.pow);
  onStack2('_CIatan2', Math.atan2);
  onStack2('_CIfmod', (x, y) => x % y);
  // For processors with the faulty division; `_adjust_fdiv` says that this is none
  for (const name of ['m16i', 'm32', 'm32i', 'm64', 'r']) for (const kind of ['fdiv', 'fdivr']) {
    if (kind === 'fdiv' || name !== 'r') crt.register(`_adj_${kind}_${name}`, 0, () => 0);
  }

  crt.register('modf', 0, () => {
    const x = readDouble(0), whole = Math.trunc(x);
    writeDouble(emu.readArg(2), whole);
    cpu.fpuPushVal(Number.isFinite(x) ? x - whole : 0);
    return 0;
  });
  crt.register('frexp', 0, () => {
    const x = readDouble(0);
    let exponent = 0, part = x;
    if (x && Number.isFinite(x)) {
      exponent = Math.floor(Math.log2(Math.abs(x))) + 1;
      part = x / 2 ** (exponent - 1) / 2;
      if (Math.abs(part) >= 1) { part /= 2; exponent++; } else if (Math.abs(part) < 0.5) { part *= 2; exponent--; }
    }
    memory.writeU32(emu.readArg(2), exponent);
    cpu.fpuPushVal(part);
    return 0;
  });
  // char *_ecvt(double, int digits, int *point, int *sign), _fcvt: digits after the point
  const cvt = emu.allocHeap(CVT_SIZE);
  const convert = (digits: string, point: number, negative: boolean): number => {
    memory.writeU32(emu.readArg(3), point);
    memory.writeU32(emu.readArg(4), negative ? 1 : 0);
    memory.writeCString(cvt, digits.slice(0, CVT_SIZE - 1));
    return cvt;
  };
  crt.register('_ecvt', 0, () => {
    const x = readDouble(0), count = Math.max(0, emu.readArg(2) | 0);
    if (!x) return convert('0'.repeat(count), 0, false);
    const [digits, exponent] = Math.abs(x).toExponential(Math.min(100, Math.max(0, count - 1))).split('e');
    return convert(digits.replace('.', '').slice(0, count), Number(exponent) + 1, x < 0);
  });
  crt.register('_fcvt', 0, () => {
    const x = readDouble(0), [whole, part = ''] = Math.abs(x).toFixed(Math.max(0, Math.min(100, emu.readArg(2) | 0))).split('.');
    if (whole !== '0') return convert(whole + part, whole.length, x < 0);
    const digits = part.replace(/^0+/, '');
    return convert(digits, x ? digits.length - part.length : 0, x < 0);
  });
  crt.register('_gcvt', 0, () => {
    const x = readDouble(0), to = emu.readArg(3);
    memory.writeCString(to, String(Number(x.toPrecision(Math.max(1, Math.min(100, emu.readArg(2)))))).replace(/^(-?\d+)$/, '$1.'));
    return to;
  });
  const toText = (signed: boolean) => (): number => {
    const value = emu.readArg(0), to = emu.readArg(1), base = emu.readArg(2);
    memory.writeCString(to, (signed && base === 10 ? value | 0 : value >>> 0).toString(base));
    return to;
  };
  crt.register('_itoa', 0, toText(true));
  crt.register('_ltoa', 0, toText(true));
  crt.register('wcstod', 0, () => {
    const at = emu.readArg(0), end = emu.readArg(1);
    const [all, , number] = /^(\s*)([+-]?(?:\d+\.?\d*|\.\d+)(?:[eEdD][+-]?\d+)?)?/.exec(memory.readUTF16String(at))!;
    if (end) memory.writeU32(end, number ? at + all.length * 2 : at);
    cpu.fpuPushVal(number ? parseFloat(number.replace(/d/i, 'e')) : 0);
    return 0;
  });

  // --- strings ---
  crt.register('strncat', 0, () => {
    const [to, from, count] = [0, 1, 2].map(i => emu.readArg(i));
    let end = to, i = 0;
    while (memory.readU8(end)) end++;
    for (let c = 0; i < count && (c = memory.readU8(from + i)); i++) memory.writeU8(end + i, c);
    memory.writeU8(end + i, 0);
    return to;
  });
  crt.register('wcsncat', 0, () => {
    const [to, from, count] = [0, 1, 2].map(i => emu.readArg(i));
    memory.writeUTF16String(to + memory.readUTF16String(to).length * 2, memory.readUTF16String(from).slice(0, count));
    return to;
  });
  const lower = (c: number): number => (c >= 0x41 && c <= 0x5A ? c + 0x20 : c);
  crt.register('_memicmp', 0, () => {
    const [a, b, count] = [0, 1, 2].map(i => emu.readArg(i));
    for (let i = 0; i < count; i++) {
      const difference = lower(memory.readU8(a + i)) - lower(memory.readU8(b + i));
      if (difference) return difference;
    }
    return 0;
  });
  crt.register('_strrev', 0, () => {
    const at = emu.readArg(0);
    let end = at;
    while (memory.readU8(end)) end++;
    for (let a = at, b = end - 1; a < b; a++, b--) {
      const c = memory.readU8(a);
      memory.writeU8(a, memory.readU8(b));
      memory.writeU8(b, c);
    }
    return at;
  });
  const changeCase = (from: number, to: number) => (): number => {
    const at = emu.readArg(0);
    for (let i = at, c = 0; (c = memory.readU8(i)); i++) if (c >= from && c < from + 26) memory.writeU8(i, c - from + to);
    return at;
  };
  crt.register('_strlwr', 0, changeCase(0x41, 0x61));
  crt.register('_strupr', 0, changeCase(0x61, 0x41));
  crt.register('_strset', 0, () => {
    const at = emu.readArg(0);
    for (let i = at; memory.readU8(i); i++) memory.writeU8(i, emu.readArg(1) & 0xFF);
    return at;
  });
  crt.register('wcspbrk', 0, () => {
    const at = emu.readArg(0), wanted = memory.readUTF16String(emu.readArg(1));
    const found = [...Array(memory.readUTF16String(at).length).keys()].find(i => wanted.includes(String.fromCharCode(memory.readU16(at + i * 2))));
    return found === undefined ? 0 : at + found * 2;
  });
  const environment = new Map<string, number>();
  crt.register('_wgetenv', 0, () => {
    const name = memory.readUTF16String(emu.readArg(0)).toUpperCase(), value = emu.envVars.get(name);
    if (value === undefined) return 0;
    if (!environment.has(name)) {
      const at = emu.allocHeap(value.length * 2 + 2);
      memory.writeUTF16String(at, value);
      environment.set(name, at);
    }
    return environment.get(name)!;
  });
  crt.register('bsearch', 0, () => { // (key, array, count, size, compare)
    const [key, array, count, size, compare] = [0, 1, 2, 3, 4].map(i => emu.readArg(i));
    let low = 0, high = count - 1;
    while (low <= high) {
      const middle = (low + high) >> 1, order = (emu.callCallback(compare, [key, array + middle * size]) ?? 0) | 0;
      if (!order) return array + middle * size;
      if (order < 0) high = middle - 1; else low = middle + 1;
    }
    return 0;
  });
  crt.register('_heapmin', 0, () => 0);
  crt.register('_heapchk', 0, () => -2); // _HEAPOK
}
