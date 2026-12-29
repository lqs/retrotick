import type { Emulator } from '../../emulator';
import type { WindowInfo, WndClassInfo } from './types';

const GCL_MENUNAME = -8;
const GCL_HBRBACKGROUND = -10;
const GCL_HCURSOR = -12;
const GCL_HICON = -14;
const GCL_HMODULE = -16;
const GCL_CBWNDEXTRA = -18;
const GCL_CBCLSEXTRA = -20;
const GCL_WNDPROC = -24;
const GCL_STYLE = -26;
const GCW_ATOM = -32;
const GCL_HICONSM = -34;

type NumericField = 'menuName' | 'hbrBackground' | 'hCursor' | 'hIcon' | 'hInstance' | 'cbWndExtra'
  | 'cbClsExtra' | 'wndProc' | 'style' | 'hIconSm';

const FIELDS: Record<number, NumericField> = {
  [GCL_MENUNAME]: 'menuName', [GCL_HBRBACKGROUND]: 'hbrBackground', [GCL_HCURSOR]: 'hCursor',
  [GCL_HICON]: 'hIcon', [GCL_HMODULE]: 'hInstance', [GCL_CBWNDEXTRA]: 'cbWndExtra',
  [GCL_CBCLSEXTRA]: 'cbClsExtra', [GCL_WNDPROC]: 'wndProc', [GCL_STYLE]: 'style', [GCL_HICONSM]: 'hIconSm',
};

/** View of the class extra bytes at an index, or null when out of range */
function extraAt(cls: WndClassInfo, index: number): DataView | null {
  if (index < 0 || index + 4 > cls.cbClsExtra) return null;
  cls.extraBytes ??= new Uint8Array(cls.cbClsExtra);
  return index + 4 <= cls.extraBytes.length ? new DataView(cls.extraBytes.buffer, index, 4) : null;
}

export function registerClassLong(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  const read = (cls: WndClassInfo, index: number): number => {
    if (index === GCW_ATOM) {
      for (const [atom, name] of emu.atomToClassName) if (name === cls.className) return atom;
      return 0;
    }
    const field = FIELDS[index];
    return field ? cls[field] ?? 0 : extraAt(cls, index)?.getUint32(0, true) ?? 0;
  };
  const classOf = () => emu.handles.getType(emu.readArg(0)) === 'window'
    ? emu.handles.get<WindowInfo>(emu.readArg(0))!.classInfo : null;

  for (const suffix of ['A', 'W']) {
    user32.register(`GetClassLong${suffix}`, 2, () => {
      const cls = classOf();
      return cls ? read(cls, emu.readArg(1) | 0) : 0;
    });
    user32.register(`SetClassLong${suffix}`, 3, () => {
      const cls = classOf();
      const index = emu.readArg(1) | 0;
      const value = emu.readArg(2);
      if (!cls) return 0;
      const old = read(cls, index);
      const field = FIELDS[index];
      if (field) cls[field] = value;
      else extraAt(cls, index)?.setUint32(0, value, true);
      return old;
    });
  }
}
