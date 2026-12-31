import type { Emulator } from '../../emulator';
import { registerWin16UserWindow } from './window';
import { registerWin16UserWindowWords } from './window-words';
import { registerWin16UserMessage } from './message';
import { registerWin16UserPaint } from './paint';
import { registerWin16UserRect } from './rect';
import { registerWin16UserDialog } from './dialog';
import { registerSharedUser } from './shared-user';
import { registerWin16DialogBoxes } from './dialog-box';
import { registerWin16UserResource } from './resource';
import { registerWin16UserIcon } from './icon';
import { registerWin16UserMisc } from './misc';
import { registerWin16UserScroll } from './scroll';
import { registerWin16UserAtom } from './atom';
import { registerWin16UserComm } from './comm';
import { registerWin16UserDlgDir } from './dlgdir';
import { registerWin16UserStubs } from './stubs';

export type ReadFarPtr = (byteOffset: number) => number;
export type ReadRect = (ptr: number) => { left: number; top: number; right: number; bottom: number };
export type WriteRect = (ptr: number, left: number, top: number, right: number, bottom: number) => void;

export type ResolveFarPtr = (raw: number) => number;

export interface Win16UserHelpers {
  readFarPtr: ReadFarPtr;
  resolveFarPtr: ResolveFarPtr;
  readRect: ReadRect;
  writeRect: WriteRect;
  clientOrigin: (hwnd: number) => { x: number; y: number };
  /** Where GetClassInfo has put the description of a class, and the system class behind that */
  describedClasses: Map<number, string | undefined>;
}

export function registerWin16User(emu: Emulator): void {
  const user = emu.registerModule16('USER');

  // Read a far pointer from the stack and convert segment:offset to linear address
  const readFarPtr: ReadFarPtr = (byteOffset: number) => {
    const raw = emu.readArg16DWord(byteOffset);
    const off = raw & 0xFFFF;
    const seg = (raw >>> 16) & 0xFFFF;
    if (!seg) return off; // NULL or near pointer
    return (emu.cpu.segBases.get(seg) ?? (seg * 16)) + off;
  };

  const readRect: ReadRect = (ptr: number) => ({
    left: emu.memory.readI16(ptr),
    top: emu.memory.readI16(ptr + 2),
    right: emu.memory.readI16(ptr + 4),
    bottom: emu.memory.readI16(ptr + 6),
  });

  const writeRect: WriteRect = (ptr: number, left: number, top: number, right: number, bottom: number) => {
    emu.memory.writeU16(ptr, left & 0xFFFF);
    emu.memory.writeU16(ptr + 2, top & 0xFFFF);
    emu.memory.writeU16(ptr + 4, right & 0xFFFF);
    emu.memory.writeU16(ptr + 6, bottom & 0xFFFF);
  };

  // Resolve a raw far pointer (offset:segment packed as U32) to a linear address
  const resolveFarPtr: ResolveFarPtr = (raw: number) => {
    const off = raw & 0xFFFF;
    const seg = (raw >>> 16) & 0xFFFF;
    if (!seg) return off;
    return (emu.cpu.segBases.get(seg) ?? (seg * 16)) + off;
  };

  const helpers: Win16UserHelpers = { readFarPtr, resolveFarPtr, readRect, writeRect, clientOrigin: hwnd => emu.originOnScreen(hwnd), describedClasses: new Map() };

  registerWin16UserWindow(emu, user, helpers);
  registerWin16UserWindowWords(emu, user, helpers);
  registerWin16UserMessage(emu, user, helpers);
  registerWin16UserPaint(emu, user, helpers);
  registerWin16UserRect(emu, user, helpers);
  registerWin16UserDialog(emu, user, helpers);
  registerSharedUser(emu, user);
  registerWin16DialogBoxes(emu, user);
  registerWin16UserResource(emu, user, helpers);
  registerWin16UserIcon(emu, user);
  registerWin16UserMisc(emu, user, helpers);
  registerWin16UserScroll(emu, user, helpers);
  registerWin16UserAtom(emu, user);
  registerWin16UserComm(emu, user);
  registerWin16UserDlgDir(emu, user);
  registerWin16UserStubs(emu, user);
}
