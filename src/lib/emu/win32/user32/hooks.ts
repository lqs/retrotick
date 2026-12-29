import type { Emulator, WinMsg } from '../../emulator';
import { WM_KEYDOWN, WM_KEYUP, WM_MBUTTONDBLCLK, WM_MOUSEMOVE, WM_SYSKEYDOWN, WM_SYSKEYUP } from '../types';

const WH_KEYBOARD = 2, WH_GETMESSAGE = 3, WH_CBT = 5, WH_MOUSE = 7;
const HC_ACTION = 0, HC_NOREMOVE = 3;
const PM_NOREMOVE = 0, PM_REMOVE = 1;
const SIZEOF_MOUSEHOOKSTRUCT = 20;

interface Hook { idHook: number; lpfn: number; hMod: number }

export function registerHooks(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  const setHook = (idHook: number, lpfn: number, hMod: number): number => {
    if (!lpfn) return 0;
    const hook: Hook = { idHook, lpfn, hMod };
    if (idHook === WH_CBT) emu.cbtHooks.push(hook);
    else emu.hooks.unshift(hook); // the newest comes first
    return emu.handles.alloc('hook', hook);
  };
  const removeHook = (hook: Hook | null | undefined): number => {
    if (!hook) return 0;
    const list = hook.idHook === WH_CBT ? emu.cbtHooks : emu.hooks;
    const index = list.findIndex(h => h === hook);
    if (index >= 0) list.splice(index, 1);
    return 1;
  };

  const setWindowsHookEx = () => setHook(emu.readArg(0) | 0, emu.readArg(1), emu.readArg(2)); // (type, procedure, module, thread)
  user32.register('SetWindowsHookExA', 4, setWindowsHookEx);
  user32.register('SetWindowsHookExW', 4, setWindowsHookEx);
  const setWindowsHook = () => setHook(emu.readArg(0) | 0, emu.readArg(1), 0); // (type, procedure)
  user32.register('SetWindowsHookA', 2, setWindowsHook);
  user32.register('SetWindowsHookW', 2, setWindowsHook);

  user32.register('UnhookWindowsHookEx', 1, () => {
    const handle = emu.readArg(0);
    const removed = removeHook(emu.handles.get<Hook>(handle));
    if (removed) emu.handles.free(handle);
    return removed;
  });
  user32.register('UnhookWindowsHook', 2, () => { // (type, procedure)
    const idHook = emu.readArg(0) | 0, lpfn = emu.readArg(1);
    const list = (idHook === WH_CBT ? emu.cbtHooks : emu.hooks) as Hook[];
    return removeHook(list.find(h => h.idHook === idHook && h.lpfn === lpfn));
  });

  // CallNextHookEx(hook, code, wParam, lParam)
  user32.register('CallNextHookEx', 4, () => {
    const current = emu.currentHook;
    const next = current && emu.hooks.slice(emu.hooks.indexOf(current) + 1).find(h => h.idHook === current.idHook);
    return next ? callHook(emu, next, emu.readArg(1), emu.readArg(2), emu.readArg(3)) : 0;
  });
}

function callHook(emu: Emulator, hook: Hook, code: number, wParam: number, lParam: number): number {
  const previous = emu.currentHook;
  emu.currentHook = hook;
  const result = emu.callCallback(hook.lpfn, [code, wParam, lParam]) ?? 0;
  emu.currentHook = previous;
  return result;
}

const isKeyMessage = (message: number): boolean => [WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP].includes(message);
const isMouseMessage = (message: number): boolean => message >= WM_MOUSEMOVE && message <= WM_MBUTTONDBLCLK;

/**
 * Show a message that a program retrieves to its hooks. False when a hook took it away.
 * pMsg holds the message already; a WH_GETMESSAGE hook may change it there.
 */
export function runMessageHooks(emu: Emulator, pMsg: number, msg: WinMsg, removed: boolean): boolean {
  if (!emu.hooks.length) return true;
  const first = (idHook: number) => emu.hooks.find(h => h.idHook === idHook);
  const code = removed ? HC_ACTION : HC_NOREMOVE;

  const keyboard = isKeyMessage(msg.message) && first(WH_KEYBOARD);
  if (keyboard && callHook(emu, keyboard, code, msg.wParam, msg.lParam)) return false;

  const mouse = isMouseMessage(msg.message) && first(WH_MOUSE);
  if (mouse) {
    // MOUSEHOOKSTRUCT: point on the screen, window, hit-test code, extra information
    const info = emu.allocHeap(SIZEOF_MOUSEHOOKSTRUCT);
    const POINT_IN_MSG = 20, HTCLIENT = 1;
    [emu.memory.readU32(pMsg + POINT_IN_MSG), emu.memory.readU32(pMsg + POINT_IN_MSG + 4), msg.hwnd, HTCLIENT, 0]
      .forEach((value, i) => emu.memory.writeU32(info + i * 4, value));
    if (callHook(emu, mouse, code, msg.message, info)) return false;
  }

  const retrieved = first(WH_GETMESSAGE);
  if (retrieved) callHook(emu, retrieved, HC_ACTION, removed ? PM_REMOVE : PM_NOREMOVE, pMsg);
  return true;
}
