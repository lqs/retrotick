import type { Emulator } from '../../emulator';
import { getKeyboardLayout, loadSettings } from '../../../regional-settings';
import { WM_KEYDOWN, WM_KEYUP, WM_MOUSEMOVE } from '../types';

const QS_KEY = 1, QS_MOUSEMOVE = 2, QS_MOUSEBUTTON = 4, QS_POSTMESSAGE = 8, QS_TIMER = 0x10, QS_PAINT = 0x20, QS_SENDMESSAGE = 0x40;
const WM_PAINT = 0x000F, WM_TIMER = 0x0113, WM_SYSKEYUP = 0x0105, WM_LBUTTONDOWN = 0x0201, WM_MOUSELAST = 0x020E;
const KEYEVENTF_KEYUP = 2;
const ERROR_INVALID_THREAD_ID = 1444;

/** What waits in the message queue, and input that a program makes itself */
export function registerInputState(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL'), { memory } = emu;
  const kindOf = (message: number): number => {
    if (message >= WM_KEYDOWN && message <= WM_SYSKEYUP + 2) return QS_KEY;
    if (message === WM_MOUSEMOVE) return QS_MOUSEMOVE;
    if (message >= WM_LBUTTONDOWN && message <= WM_MOUSELAST) return QS_MOUSEBUTTON;
    return message === WM_TIMER ? QS_TIMER : message === WM_PAINT ? QS_PAINT : QS_POSTMESSAGE;
  };
  const waiting = () => {
    let kinds = emu.messageQueue.reduce((all, { message }) => all | kindOf(message), 0);
    if (emu.handles.findByType<{ needsPaint?: boolean; visible?: boolean; ownerThreadId?: number }>('window').some(([, wnd]) => wnd?.needsPaint && wnd.visible && emu.isOwnWindow(wnd))) kinds |= QS_PAINT;
    return kinds & ~QS_SENDMESSAGE;
  };
  user32.register('GetQueueStatus', 1, () => { // high word: there now; low word: new since the last call
    const kinds = waiting() & emu.readArg(0);
    return ((kinds << 16) | kinds) >>> 0;
  });
  user32.register('GetInputState', 0, () => (waiting() & (QS_KEY | QS_MOUSEBUTTON) ? 1 : 0));
  user32.register('PostThreadMessageA', 4, () => { // (thread, message, wParam, lParam)
    const id = emu.readArg(0), thread = emu.threads.find(one => one.id === id);
    if (!thread && emu.threads.length) { emu.lastError = ERROR_INVALID_THREAD_ID; return 0; }
    emu.postMessage(0, emu.readArg(1), emu.readArg(2), emu.readArg(3), thread);
    return 1;
  });
  user32.register('PostThreadMessageW', 4, emu.apiDefs.get('USER32.DLL:PostThreadMessageA')!.handler!);
  user32.register('keybd_event', 4, () => { // (key, scan code, flags, extra)
    const key = emu.readArg(0) & 0xFF, scan = (emu.readArg(1) & 0xFF) << 16, up = (emu.readArg(2) & KEYEVENTF_KEYUP) !== 0;
    if (up) emu.keyStates.delete(key); else emu.keyStates.add(key);
    emu.postMessage(emu.focusedWindow || emu.mainWindow, up ? WM_KEYUP : WM_KEYDOWN, key, (scan | (up ? 0xC0000001 : 1)) >>> 0);
    return 0;
  });
  user32.register('GetKeyboardLayoutNameA', 1, () => {
    memory.writeCString(emu.readArg(0), getKeyboardLayout(loadSettings().keyboardLayout).hkl.toString(16).padStart(8, '0'));
    return 1;
  });
  const formatName = (wide: boolean) => () => { // (format, buffer, size)
    const name = emu.windowMessageName(emu.readArg(0)), size = emu.readArg(2) | 0;
    if (!name || size <= 0) return 0;
    const text = name.slice(0, size - 1);
    if (wide) memory.writeUTF16String(emu.readArg(1), text); else memory.writeCString(emu.readArg(1), text);
    return text.length;
  };
  user32.register('GetClipboardFormatNameA', 3, formatName(false));
  user32.register('GetClipboardFormatNameW', 3, formatName(true));
  user32.register('PackDDElParam', 3, () => { // (message, low, high)
    const block = emu.allocHeap(8);
    memory.writeU32(block, emu.readArg(1));
    memory.writeU32(block + 4, emu.readArg(2));
    return block;
  });
}
