import type { Emulator, Win16Module } from '../../emulator';
import type { NeCpu } from '../../machine/ne-machine';
import { ALIAS_SELECTOR_BASE, HW_SELECTOR_BASE, SELECTOR_STEP } from '../../ne-selectors';

const FULL_SEGMENT = 0xFFFF;
/** Descriptor access byte, low byte of the SelectorAccessRights value */
const RIGHTS_CODE = 0x08;
const RIGHTS_USER_CODE = 0xFA, RIGHTS_USER_DATA = 0xF2;

/** KERNEL functions that create and edit LDT descriptors */
export function registerKernelSelectors(kernel: Win16Module, emu: Emulator): void {
  const cpu = emu.cpu as unknown as NeCpu;
  const { segBases, segLimits } = cpu;
  let nextSelector = ALIAS_SELECTOR_BASE;
  const released: number[] = [];

  const reserve = (count: number): number => {
    if (count === 1 && released.length) return released.pop()!;
    const first = nextSelector;
    if (first + count * SELECTOR_STEP > HW_SELECTOR_BASE) return 0;
    nextSelector += count * SELECTOR_STEP;
    return first;
  };
  const copyDescriptor = (dst: number, src: number, executable: boolean): void => {
    segBases.set(dst, segBases.get(src) ?? 0);
    segLimits.set(dst, segLimits.get(src) ?? FULL_SEGMENT);
    cpu.setCode(dst, executable);
  };
  const alias = (src: number, executable: boolean): number => {
    if (!segBases.has(src)) return 0;
    const sel = reserve(1);
    if (sel) copyDescriptor(sel, src, executable);
    return sel;
  };

  // --- Ordinal 170: AllocCStoDSAlias(selector) — 2 bytes (word) ---
  kernel.register('AllocCStoDSAlias', 2, () => alias(emu.readArg16(0), false), 170);

  // --- Ordinal 171: AllocDStoCSAlias(word) — 2 bytes ---
  kernel.register('AllocDStoCSAlias', 2, () => alias(emu.readArg16(0), true), 171);

  // --- Ordinal 172: AllocAlias(word) — 2 bytes ---
  kernel.register('AllocAlias', 2, () => {
    const src = emu.readArg16(0);
    return alias(src, cpu.isCode(src));
  }, 172);

  // --- Ordinal 175: AllocSelector(word) — 2 bytes ---
  kernel.register('AllocSelector', 2, () => {
    // A non-zero argument names the selector whose descriptor is copied
    const src = emu.readArg16(0);
    if (src) return alias(src, cpu.isCode(src));
    const sel = reserve(1);
    if (sel) { segBases.set(sel, 0); segLimits.set(sel, 0); }
    return sel;
  }, 175);

  // --- Ordinal 206: AllocSelectorArray(word) — 2 bytes ---
  kernel.register('AllocSelectorArray', 2, () => {
    const count = emu.readArg16(0);
    const first = reserve(count);
    if (first) for (let i = 0; i < count; i++) segBases.set(first + i * SELECTOR_STEP, 0);
    return first;
  }, 206);

  // --- Ordinal 176: FreeSelector(selector) — 2 bytes (word) ---
  kernel.register('FreeSelector', 2, () => {
    const sel = emu.readArg16(0);
    if (sel < ALIAS_SELECTOR_BASE || sel >= nextSelector || !segBases.has(sel)) return sel;
    cpu.setCode(sel, false);
    segLimits.delete(sel);
    segBases.delete(sel);
    released.push(sel);
    return 0;
  }, 176);

  // --- Ordinal 177: PrestoChangoSelector(word word) — 4 bytes ---
  // Copies a descriptor, toggling its code/data attribute
  kernel.register('PrestoChangoSelector', 4, () => {
    const [src, dst] = emu.readPascalArgs16([2, 2]);
    if (!segBases.has(src)) return 0;
    copyDescriptor(dst, src, !cpu.isCode(src));
    return dst;
  }, 177);

  // --- Ordinal 186: GetSelectorBase(word) — 2 bytes ---
  kernel.register('GetSelectorBase', 2, () => segBases.get(emu.readArg16(0)) ?? 0, 186);

  // --- Ordinal 187: SetSelectorBase(word long) — 6 bytes ---
  kernel.register('SetSelectorBase', 6, () => {
    const [sel, base] = emu.readPascalArgs16([2, 4]);
    segBases.set(sel, base);
    return sel;
  }, 187);

  // --- Ordinal 188: GetSelectorLimit(word) — 2 bytes ---
  kernel.register('GetSelectorLimit', 2, () => segLimits.get(emu.readArg16(0)) ?? FULL_SEGMENT, 188);

  // --- Ordinal 189: SetSelectorLimit(word long) — 6 bytes ---
  kernel.register('SetSelectorLimit', 6, () => {
    const [sel, limit] = emu.readPascalArgs16([2, 4]);
    segLimits.set(sel, limit);
    return 0;
  }, 189);

  // --- Ordinal 196: SelectorAccessRights(word word word) — 6 bytes ---
  kernel.register('SelectorAccessRights', 6, () => {
    const [sel, set, rights] = emu.readPascalArgs16([2, 2, 2]);
    if (!set) return cpu.isCode(sel) ? RIGHTS_USER_CODE : RIGHTS_USER_DATA;
    cpu.setCode(sel, (rights & RIGHTS_CODE) !== 0);
    return 0;
  }, 196);
}
