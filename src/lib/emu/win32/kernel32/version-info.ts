import type { Emulator } from '../../emulator';
import { ERROR_INVALID_PARAMETER } from '../types';

const ERROR_OLD_WIN_VERSION = 1150;
const VER_MINORVERSION = 0x01, VER_MAJORVERSION = 0x02, VER_BUILDNUMBER = 0x04, VER_PLATFORMID = 0x08;
const VER_SERVICEPACKMINOR = 0x10, VER_SERVICEPACKMAJOR = 0x20, VER_SUITENAME = 0x40, VER_PRODUCT_TYPE = 0x80;
const VER_EQUAL = 1, VER_GREATER = 2, VER_GREATER_EQUAL = 3, VER_LESS = 4, VER_LESS_EQUAL = 5, VER_AND = 6, VER_OR = 7;
const VER_NT_WORKSTATION = 1;
/** The parts of a version are compared together, the first one first, with the condition of the first one asked for */
const VERSION_PARTS = [VER_MAJORVERSION, VER_MINORVERSION, VER_SERVICEPACKMAJOR, VER_SERVICEPACKMINOR];
const CONDITION_BITS = 3n, CONDITION_MASK = 7n;

const shiftOf = (type: number): bigint => BigInt(Math.log2(type)) * CONDITION_BITS;

/** VerSetConditionMask and VerifyVersionInfo: this is a workstation without suites (VER_SUITE_*) or service pack */
export function registerVersionInfo(emu: Emulator): void {
  const setConditionMask = (): number => { // (mask, type, condition)
    let mask = BigInt(emu.readArg(0)) | BigInt(emu.readArg(1)) << 32n;
    const types = emu.readArg(2), condition = BigInt(emu.readArg(3)) & CONDITION_MASK;
    // Only the highest of several types counts
    if (types && condition) mask |= condition << shiftOf(1 << (31 - Math.clz32(types)));
    emu.cpu.reg[2] = Number(BigInt.asIntN(32, mask >> 32n));
    return Number(mask & 0xFFFFFFFFn);
  };
  const compare = (actual: number, wanted: number, condition: number): boolean => {
    switch (condition) {
      case VER_EQUAL: return actual === wanted;
      case VER_GREATER: return actual > wanted;
      case VER_GREATER_EQUAL: return actual >= wanted;
      case VER_LESS: return actual < wanted;
      case VER_LESS_EQUAL: return actual <= wanted;
      default: return false;
    }
  };
  const verify = (wide: boolean) => (): number => { // (info, types, mask)
    const info = emu.readArg(0), types = emu.readArg(1), mask = BigInt(emu.readArg(2)) | BigInt(emu.readArg(3)) << 32n;
    const conditionOf = (type: number) => Number(mask >> shiftOf(type) & CONDITION_MASK);
    const { major, minor, build, platformId } = emu.windowsVersion, after = info + 20 + (wide ? 256 : 128); // szCSDVersion
    if (!types) { emu.lastError = ERROR_INVALID_PARAMETER; return 0; }
    const u32 = (at: number) => emu.memory.readU32(info + at);
    const wantedParts = [u32(4), u32(8), emu.memory.readU16(after), emu.memory.readU16(after + 2)], actualParts = [major, minor, 0, 0];

    const suites = emu.memory.readU16(after + 4), suiteCondition = conditionOf(VER_SUITENAME);
    const matches = [
      [VER_BUILDNUMBER, () => compare(build, u32(12), conditionOf(VER_BUILDNUMBER))],
      [VER_PLATFORMID, () => compare(platformId, u32(16), conditionOf(VER_PLATFORMID))],
      [VER_PRODUCT_TYPE, () => compare(VER_NT_WORKSTATION, emu.memory.readU8(after + 6), conditionOf(VER_PRODUCT_TYPE))],
      [VER_SUITENAME, () => (suiteCondition === VER_AND ? suites === 0 : suiteCondition === VER_OR && suites === 0)],
    ] as const;
    let result = matches.every(([type, test]) => !(types & type) || test());
    const first = VERSION_PARTS.find(type => types & type);
    if (result && first) {
      const different = VERSION_PARTS.findIndex((type, i) => types & type && actualParts[i] !== wantedParts[i]);
      result = different < 0 ? compare(0, 0, conditionOf(first)) : compare(actualParts[different], wantedParts[different], conditionOf(first));
    }
    if (!result) emu.lastError = ERROR_OLD_WIN_VERSION;
    return result ? 1 : 0;
  };

  const kernel32 = emu.registerDll('KERNEL32.DLL');
  kernel32.register('VerSetConditionMask', 4, setConditionMask);
  emu.registerDll('NTDLL.DLL').register('VerSetConditionMask', 4, setConditionMask);
  kernel32.register('VerifyVersionInfoA', 4, verify(false));
  kernel32.register('VerifyVersionInfoW', 4, verify(true));
}
