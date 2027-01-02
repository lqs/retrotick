import type { Emulator } from '../../emulator';
import { CDERR_INITIALIZATION, CDERR_STRUCTSIZE, dialogError, helpSender } from './common';

const CC_RGBINIT = 1, CC_FULLOPEN = 2, CC_PREVENTFULLOPEN = 4, CC_SHOWHELP = 8;
const CUSTOM_COLORS = 16, SIZEOF_CHOOSECOLOR = 36, SIZEOF_CHOOSECOLOR16 = 32;

/** Show the dialog for a CHOOSECOLOR structure of a 16-bit or 32-bit program */
export function chooseColor(emu: Emulator, at: number, is16Bit: boolean, raw = at): number | undefined {
  const { memory } = emu;
  if (!at) return dialogError(emu, CDERR_INITIALIZATION);
  const size = memory.readU32(at);
  if (size !== (is16Bit ? SIZEOF_CHOOSECOLOR16 : SIZEOF_CHOOSECOLOR)) return dialogError(emu, CDERR_STRUCTSIZE);
  dialogError(emu, 0);
  const owner = is16Bit ? memory.readU16(at + 4) : memory.readU32(at + 4);
  const color = at + (is16Bit ? 8 : 12), colors = memory.readU32(at + (is16Bit ? 12 : 16)), flags = memory.readU32(at + (is16Bit ? 16 : 20));
  const customAt = is16Bit ? emu.resolveFarPtr(colors) : colors;
  if (!emu.onShowCommonDialog) return 0;
  const complete = emu.suspendCall(true);
  emu.onShowCommonDialog({
    type: 'color',
    initial: flags & CC_RGBINIT ? memory.readU32(color) & 0xFFFFFF : 0,
    custom: Array.from({ length: CUSTOM_COLORS }, (_, i) => (customAt ? memory.readU32(customAt + i * 4) & 0xFFFFFF : 0xFFFFFF)),
    full: !!(flags & CC_FULLOPEN), canOpen: !(flags & (CC_PREVENTFULLOPEN | CC_FULLOPEN)),
    onHelp: flags & CC_SHOWHELP ? helpSender(emu, owner, raw) : undefined,
    onCustom: custom => { if (customAt) custom.forEach((value, i) => memory.writeU32(customAt + i * 4, value)); },
    onResult: chosen => complete(() => {
      if (chosen === null) return 0;
      memory.writeU32(color, chosen);
      return 1;
    }),
  });
  return undefined;
}
