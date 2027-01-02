/** Functions of OPENGL32.DLL: reading their arguments and putting them into display lists */
import type { Emulator, Win32Dll } from '../../emulator';
import { decodeMBCS, encodingOfCodePage } from '../../memory';
import { codePageOfCharset, getDCFont } from '../gdi32/_helpers';
import * as GL from './constants';
import type { GLContext } from './context';

/** Types of values in memory, by the letters at the end of OpenGL's names */
export type ValueType = 'b' | 's' | 'i' | 'ub' | 'us' | 'ui' | 'f' | 'd';
export const TYPE_BYTES: Record<ValueType, number> = { b: 1, s: 2, i: 4, ub: 1, us: 2, ui: 4, f: 4, d: 8 };
/** The types by their OpenGL constants */
export const TYPE_OF: Record<number, ValueType> = {
  [GL.BYTE]: 'b', [GL.UNSIGNED_BYTE]: 'ub', [GL.SHORT]: 's', [GL.UNSIGNED_SHORT]: 'us', [GL.INT]: 'i', [GL.UNSIGNED_INT]: 'ui', [GL.FLOAT]: 'f', [GL.DOUBLE]: 'd',
};
/** As a colour or normal, whole numbers go from -1 or 0 to 1 */
export function normalized(type: ValueType, value: number): number {
  switch (type) {
    case 'b': return (2 * value + 1) / 0xFF;
    case 's': return (2 * value + 1) / 0xFFFF;
    case 'i': return (2 * value + 1) / 0xFFFFFFFF;
    case 'ub': return value / 0xFF;
    case 'us': return value / 0xFFFF;
    case 'ui': return value / 0xFFFFFFFF;
    default: return value;
  }
}

const words = new Uint32Array(2), float = new Float32Array(words.buffer), double = new Float64Array(words.buffer);
export const asFloat = (bits: number): number => { words[0] = bits; return float[0]; };
export const asDouble = (low: number, high: number): number => { words[0] = low; words[1] = high; return double[0]; };
function fromWord(type: ValueType, word: number): number {
  switch (type) {
    case 'b': return word << 24 >> 24;
    case 's': return word << 16 >> 16;
    case 'i': return word | 0;
    case 'ub': return word & 0xFF;
    case 'us': return word & 0xFFFF;
    case 'f': return asFloat(word);
    default: return word >>> 0;
  }
}

interface Options {
  /** Allowed between glBegin and glEnd */
  inside?: boolean;
  /** Takes what the arguments point to out of memory, before the call may go into a display list */
  prepare?: (c: GLContext, args: number[]) => unknown[];
  extension?: boolean;
}

export class Registrar {
  /** Functions that wglGetProcAddress knows */
  readonly extensions = new Set<string>();
  constructor(readonly emu: Emulator, readonly dll: Win32Dll, readonly current: () => GLContext | null) {}

  /** A character by its code, in the character set of the font of a DC unless it is a wide one */
  characterOf(hdc: number, code: number, wide: boolean): string {
    if (wide) return String.fromCharCode(code);
    const bytes = code > 0xFF ? [code >> 8 & 0xFF, code & 0xFF] : [code];
    return decodeMBCS(Uint8Array.from(bytes), encodingOfCodePage(codePageOfCharset(getDCFont(this.emu, hdc).charset)));
  }

  /** One value from memory */
  read(address: number, type: ValueType): number {
    const { memory } = this.emu;
    if (type === 'd') return asDouble(memory.readU32(address), memory.readU32(address + 4));
    const bytes = TYPE_BYTES[type];
    return fromWord(type, bytes === 4 ? memory.readU32(address) : bytes === 2 ? memory.readU16(address) : memory.readU8(address));
  }
  readAll(address: number, type: ValueType, count: number): number[] {
    const out = new Array<number>(count), bytes = TYPE_BYTES[type];
    for (let i = 0; i < count; i++) out[i] = address ? this.read(address + i * bytes, type) : 0;
    return out;
  }
  write(address: number, type: ValueType, values: readonly number[]): void {
    if (!address) return;
    const bytes = new DataView(new ArrayBuffer(values.length * TYPE_BYTES[type]));
    values.forEach((value, i) => {
      if (type === 'd') bytes.setFloat64(i * 8, value, true);
      else if (type === 'f') bytes.setFloat32(i * 4, value, true);
      else if (TYPE_BYTES[type] === 4) bytes.setUint32(i * 4, value, true);
      else if (TYPE_BYTES[type] === 2) bytes.setUint16(i * 2, value, true);
      else bytes.setUint8(i, value);
    });
    this.emu.memory.copyFrom(address, new Uint8Array(bytes.buffer));
  }

  /** What reads arguments of the types in `signature`, which has one letter for each; u stands for ui */
  private reader(signature: string): { count: number; read: () => number[] } {
    const types = [...signature].map(letter => (letter === 'u' ? 'ui' : letter) as ValueType), { emu } = this;
    let count = 0;
    const at = types.map(type => { const first = count; count += type === 'd' ? 2 : 1; return first; });
    return {
      count,
      read: () => {
        const args = new Array<number>(types.length);
        for (let i = 0; i < args.length; i++) args[i] = types[i] === 'd' ? asDouble(emu.readArg(at[i]), emu.readArg(at[i] + 1)) : fromWord(types[i], emu.readArg(at[i]));
        return args;
      },
    };
  }

  /** A function that needs no rendering context */
  plain(name: string, signature: string, run: (...args: number[]) => number | undefined): void {
    const { count, read } = this.reader(signature);
    this.dll.register(name, count, () => run(...read()));
  }

  /** A function that is carried out at once, even while a display list is made */
  direct(name: string, signature: string, run: (c: GLContext, ...args: number[]) => number | void, { inside = false, extension = false }: Options = {}): void {
    const { count, read } = this.reader(signature);
    if (extension) this.extensions.add(name);
    this.dll.register(name, count, () => {
      const c = this.current();
      if (!c) return 0;
      if (!inside && c.assembler.mode >= 0) { c.fail(GL.INVALID_OPERATION); return 0; }
      return run(c, ...read()) ?? 0;
    });
  }

  /** A function that goes into display lists */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- what `prepare` gives is what `run` takes
  command(name: string, signature: string, run: (c: GLContext, ...args: any[]) => void, { inside = false, prepare, extension = false }: Options = {}): void {
    const { count, read } = this.reader(signature);
    if (extension) this.extensions.add(name);
    this.dll.register(name, count, () => {
      const c = this.current();
      if (!c) return 0;
      if (!inside && c.assembler.mode >= 0) { c.fail(GL.INVALID_OPERATION); return 0; }
      const args = prepare ? prepare(c, read()) : read();
      if (c.lists.recording) c.submit(() => run(c, ...args));
      else run(c, ...args);
      return 0;
    });
  }

  /** The same function by another name, as an extension */
  alias(name: string, known: string): void {
    const { stackBytes, handler } = this.emu.apiDefs.get(`OPENGL32.DLL:${known}`)!;
    this.extensions.add(name);
    this.dll.register(name, stackBytes / 4, handler!);
  }
}
