import type { Emulator } from '../../emulator';
import { encodeMBCS } from '../../memory';
import type { KernelState } from './index';
import { TILE_SIZE } from '../../ne-selectors';
import { allocGlobal } from './global-heap';

const PSP_SIZE = 0x100;
const PSP_ENVIRONMENT = 0x2C;
/** Command tail: length byte, then the text */
export const PSP_COMMAND_LINE = 0x80;
const MAX_COMMAND_LINE = 126;
const OP_INT = 0xCD, DOS_TERMINATE = 0x20;

/** Block of NUL-terminated strings ending in an empty one, then the program path */
export function getEnvironmentSelector(emu: Emulator, state: KernelState): number {
  if (!state.environmentSelector) {
    const variables = [...emu.envVars].map(([name, value]) => `${name.toUpperCase()}=${value}\0`);
    const block = encodeMBCS(`${variables.join('')}\0\x01\0${emu.shortPath(emu.exePath)}\0`);
    state.environmentSelector = allocGlobal(emu, state, block.length);
    emu.memory.copyFrom(state.environmentSelector * TILE_SIZE, block);
  }
  return state.environmentSelector;
}

/** Selector of the task's DOS program segment prefix */
export function getProgramSegmentPrefix(emu: Emulator, state: KernelState): number {
  if (!state.pspSelector) {
    state.pspSelector = allocGlobal(emu, state, PSP_SIZE);
    const psp = state.pspSelector * TILE_SIZE;
    const commandLine = encodeMBCS(emu.commandLine || '').subarray(0, MAX_COMMAND_LINE);
    emu.memory.copyFrom(psp, Uint8Array.of(OP_INT, DOS_TERMINATE));
    emu.memory.writeU16(psp + PSP_ENVIRONMENT, getEnvironmentSelector(emu, state));
    emu.memory.writeU8(psp + PSP_COMMAND_LINE, commandLine.length);
    emu.memory.copyFrom(psp + PSP_COMMAND_LINE + 1, commandLine);
    emu._dosPSP = state.pspSelector;
  }
  return state.pspSelector;
}
