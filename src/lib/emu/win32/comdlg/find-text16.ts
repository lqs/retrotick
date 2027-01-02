import type { Emulator } from '../../emulator';
import type { FindAction } from '../../common-dialogs';
import type { WindowInfo } from '../user32/types';
import { CDERR_INITIALIZATION, CDERR_STRUCTSIZE, dialogError, FRERR_BUFFERLENGTHZERO, helpSender } from './common';
import {
  FINDMSGSTRING, FR_ACTIONS, FR_DIALOGTERM, FR_DOWN, FR_FINDNEXT, FR_HIDEMATCHCASE, FR_HIDEUPDOWN, FR_HIDEWHOLEWORD, FR_MATCHCASE, FR_NOMATCHCASE,
  FR_NOUPDOWN, FR_NOWHOLEWORD, FR_REPLACE, FR_REPLACEALL, FR_SHOWHELP, FR_WHOLEWORD,
} from './find-text';

/** Members of FINDREPLACE in 16-bit programs */
const PLACE = { owner: 4, flags: 8, find: 12, replace: 16, findSize: 20, replaceSize: 22 }, SIZEOF_FINDREPLACE16 = 36;
const ACTIONS: Record<FindAction, number> = { next: FR_FINDNEXT, replace: FR_REPLACE, all: FR_REPLACEALL };

/** FindText and ReplaceText for 16-bit programs: the page shows the dialog, the program searches when a message tells it to */
export function findText16(emu: Emulator, raw: number, at: number, replace: boolean): number {
  const { memory } = emu;
  if (!at) return dialogError(emu, CDERR_INITIALIZATION);
  if (memory.readU32(at) !== SIZEOF_FINDREPLACE16) return dialogError(emu, CDERR_STRUCTSIZE);
  const pointer = (offset: number) => emu.resolveFarPtr(memory.readU32(at + offset));
  const find = pointer(PLACE.find), replaceWith = pointer(PLACE.replace), flags = memory.readU32(at + PLACE.flags);
  if (!find || !memory.readU16(at + PLACE.findSize) || (replace && (!replaceWith || !memory.readU16(at + PLACE.replaceSize)))) return dialogError(emu, FRERR_BUFFERLENGTHZERO);
  dialogError(emu, 0);
  const owner = memory.readU16(at + PLACE.owner);
  const hwnd = emu.handles.alloc('window', {
    hwnd: 0, classInfo: { className: '#32770' }, wndProc: 0, parent: owner, title: '', visible: true, style: 0, exStyle: 0, x: 0, y: 0, width: 0, height: 0, extraBytes: new Uint8Array(0),
  } as unknown as WindowInfo);
  emu.handles.get<WindowInfo>(hwnd)!.hwnd = hwnd;
  const tell = (action: number) => {
    memory.writeU32(at + PLACE.flags, (memory.readU32(at + PLACE.flags) & ~FR_ACTIONS | action) >>> 0);
    emu.postMessage(owner, emu.session.messageNumber(FINDMSGSTRING), 0, raw);
  };
  emu.findDialog = hwnd;
  emu.onShowFind?.({
    hwnd, replace,
    initial: {
      find: memory.readCString(find), replaceWith: replace ? memory.readCString(replaceWith) : '',
      down: !!(flags & FR_DOWN), matchCase: !!(flags & FR_MATCHCASE), wholeWord: !!(flags & FR_WHOLEWORD),
    },
    disabled: { direction: !!(flags & FR_NOUPDOWN), matchCase: !!(flags & FR_NOMATCHCASE), wholeWord: !!(flags & FR_NOWHOLEWORD) },
    hidden: { direction: !!(flags & FR_HIDEUPDOWN), matchCase: !!(flags & FR_HIDEMATCHCASE), wholeWord: !!(flags & FR_HIDEWHOLEWORD) },
    onHelp: flags & FR_SHOWHELP ? helpSender(emu, owner, raw) : undefined,
    onAction: (action, options) => {
      memory.writeAnsi(find, options.find, memory.readU16(at + PLACE.findSize));
      if (replace) memory.writeAnsi(replaceWith, options.replaceWith, memory.readU16(at + PLACE.replaceSize));
      const chosen = (options.down || replace ? FR_DOWN : 0) | (options.matchCase ? FR_MATCHCASE : 0) | (options.wholeWord ? FR_WHOLEWORD : 0);
      memory.writeU32(at + PLACE.flags, (memory.readU32(at + PLACE.flags) & ~(FR_DOWN | FR_MATCHCASE | FR_WHOLEWORD) | chosen) >>> 0);
      tell(ACTIONS[action]);
    },
    onClose: () => {
      tell(FR_DIALOGTERM);
      closeFindDialog(emu, hwnd);
      emu.handles.free(hwnd);
    },
  });
  return hwnd;
}

/** Take the dialog away when its window is destroyed */
export function closeFindDialog(emu: Emulator, hwnd: number): void {
  if (emu.findDialog !== hwnd) return;
  emu.findDialog = 0;
  emu.onShowFind?.(null);
}
