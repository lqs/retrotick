import type { Emulator } from '../../emulator';
import { WM_TIMER } from '../types';

/** Shortest time between two WM_TIMER messages, in milliseconds */
const USER_TIMER_MINIMUM = 10;

export function registerTimer(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  let lastOwnId = 0;
  user32.register('SetTimer', 4, () => { // (hwnd, id, elapse, procedure)
    const hwnd = emu.readArg(0), asked = emu.readArg(1), timerFunc = emu.readArg(3);
    const elapse = Math.max(emu.readArg(2), USER_TIMER_MINIMUM);
    // Without a window the id is only for changing a timer; a new one gets an id of its own
    const id = hwnd || emu.hasWin32Timer(0, asked) ? asked : ++lastOwnId;
    console.log(`[TIMER] SetTimer hwnd=0x${hwnd.toString(16)} id=${id} elapse=${elapse} timerFunc=0x${timerFunc.toString(16)}`);
    emu.clearWin32Timer(hwnd, id);

    const thread = emu.currentThread;
    // lParam lets DispatchMessage call the procedure
    const post = () => emu.postMessage(hwnd, WM_TIMER, id, timerFunc);
    const timer = globalThis.setInterval(() => {
      if (hwnd || !thread) post();
      else if (emu.threads.includes(thread)) emu.runInThread(thread, post);
      else emu.clearWin32Timer(hwnd, id);
    }, elapse);
    emu.setWin32Timer(hwnd, id, timer);
    return id || 1;
  });

  user32.register('KillTimer', 2, () => {
    const hwnd = emu.readArg(0), id = emu.readArg(1), existed = emu.hasWin32Timer(hwnd, id);
    emu.clearWin32Timer(hwnd, id);
    return existed ? 1 : 0;
  });
}
