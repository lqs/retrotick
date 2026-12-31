import type { Emulator } from '../../emulator';
import type { WindowInfo } from './types';
import { WM_GETTEXT, WM_GETTEXTLENGTH, WS_CHILD } from '../types';

const WM_COPYDATA = 0x004A, COPYDATA_SIZE = 12;
const SW_HIDE = 0, ERROR_TIMEOUT = 1460;

/** Functions that only look at a window */
const QUESTIONS = [
  'GetWindowLongA', 'GetWindowLongW', 'GetClassNameA', 'GetClassNameW', 'GetWindowTextA', 'GetWindowTextW',
  'GetWindowTextLengthA', 'GetWindowTextLengthW', 'IsIconic', 'IsZoomed', 'IsWindowVisible', 'IsWindowEnabled',
  'GetWindowRect', 'GetPropA', 'GetPropW', 'GetWindowPlacement',
];

type Foreign = NonNullable<ReturnType<Emulator['session']['foreignWindow']>>;

/** Lets the functions of USER32 work with the windows of other programs. To be called after all are registered. */
export function registerForeignWindows(emu: Emulator): void {
  const arg = (index: number) => emu.readArg(index);
  /** Handle a call for a window of another program differently */
  const forForeign = (name: string, handler: (window: Foreign, own: () => number | undefined) => number | undefined): void => {
    const definition = emu.apiDefs.get(`USER32.DLL:${name}`)!, own = definition.handler;
    definition.handler = () => {
      const hwnd = arg(0), foreign = emu.handles.getType(hwnd) === 'window' ? null : emu.session.foreignWindow(emu, hwnd);
      return foreign ? handler(foreign, () => own(emu)) : own(emu);
    };
  };

  for (const name of QUESTIONS) {
    forForeign(name, ({ wnd }, ask) => {
      const hwnd = arg(0);
      emu.handles.set(hwnd, 'window', wnd);
      try { return ask(); } finally { emu.handles.free(hwnd); }
    });
  }
  forForeign('IsWindow', () => 1);
  forForeign('GetWindowThreadProcessId', ({ emu: other, wnd }) => {
    if (arg(1)) emu.memory.writeU32(arg(1), other.pid);
    return wnd.ownerThreadId ?? other.threads[0]?.id ?? other.pid;
  });

  const activate = ({ emu: other }: Foreign) => { other.onActivate?.(); return 1; };
  forForeign('SetForegroundWindow', activate);
  forForeign('BringWindowToTop', activate);
  forForeign('ShowWindow', window => {
    if (arg(1) !== SW_HIDE && window.wnd.visible) activate(window);
    return window.wnd.visible ? 1 : 0;
  });

  // --- Messages ---

  /** A message whose parameter points to data gets a copy of them in the memory of the other program */
  const translate = (other: Emulator, [hwnd, message, wParam, lParam]: number[]): { args: [number, number, number, number]; done: () => void } => {
    if (message !== WM_COPYDATA || !lParam) return { args: [hwnd, message, wParam, lParam], done: () => {} };
    const [kind, size, data] = [0, 4, 8].map(at => emu.memory.readU32(lParam + at));
    const copy = other.allocHeap(COPYDATA_SIZE + size), bytes = size ? emu.memory.slice(data, size) : new Uint8Array(0);
    [kind, size, copy + COPYDATA_SIZE].forEach((value, i) => other.memory.writeU32(copy + i * 4, value));
    other.memory.copyFrom(copy + COPYDATA_SIZE, bytes);
    return { args: [hwnd, message, wParam, copy], done: () => { other.callApi('KERNEL32.DLL:HeapFree', 0, 0, copy); } };
  };
  /** Sends the message of the current call and lets the thread wait; `finish` turns the answer, null without one, into the result */
  const send = ({ emu: other, wnd }: Foreign, finish: (answer: number | null) => number, timeout?: number): number | undefined => {
    const { args, done } = translate(other, [0, 1, 2, 3].map(arg));
    let answer: number | null = null, timer: ReturnType<typeof setTimeout> | undefined;
    const wake = emu.parkThen(() => finish(answer), emu._currentThunkStackBytes, true);
    if (!wake) { // inside a callback that nothing else can run beside: the answer comes too late
      emu.session.send(emu, other, wnd, args, done);
      return finish(null);
    }
    const giveUp = emu.session.send(emu, other, wnd, args, result => {
      clearTimeout(timer);
      if (result !== null) done();
      answer = result;
      wake();
    });
    if (timeout !== undefined) timer = setTimeout(giveUp, timeout);
    return undefined;
  };

  for (const suffix of ['A', 'W']) {
    forForeign(`PostMessage${suffix}`, ({ emu: other }) => {
      emu.session.post(emu, other, arg(0), arg(1), arg(2), arg(3));
      return 1;
    });
    forForeign(`SendMessage${suffix}`, window => {
      const text = window.wnd.title ?? '';
      if (arg(1) === WM_GETTEXTLENGTH) return text.length;
      if (arg(1) === WM_GETTEXT) return emu.callApi(`USER32.DLL:GetWindowText${suffix}`, arg(0), arg(3), arg(2));
      return send(window, answer => answer ?? 0);
    });
    forForeign(`SendNotifyMessage${suffix}`, ({ emu: other, wnd }) => {
      emu.session.send(emu, other, wnd, [arg(0), arg(1), arg(2), arg(3)], () => {});
      return 1;
    });
    forForeign(`SendMessageTimeout${suffix}`, window => { // (window, message, wParam, lParam, flags, timeout, result)
      const result = arg(6);
      return send(window, answer => {
        if (answer === null) { emu.lastError = ERROR_TIMEOUT; return 0; }
        if (result) emu.memory.writeU32(result, answer >>> 0);
        return 1;
      }, arg(5));
    });

    // --- Search ---

    const wide = suffix === 'W';
    const read = (address: number) => (wide ? emu.memory.readUTF16String(address) : emu.memory.readCString(address)).toUpperCase();
    const search = (after: number, classAddress: number, titleAddress: number): number => {
      if (classAddress && classAddress < 0x10000) return 0; // an atom of this program
      const className = classAddress ? read(classAddress) : null, title = titleAddress ? read(titleAddress) : null;
      const windows = emu.session.others(emu).filter(other => !other.isNE).flatMap(other => other.handles.findByType<WindowInfo>('window'))
        .filter(([, wnd]) => !(wnd.style & WS_CHILD));
      return windows.slice(windows.findIndex(([hwnd]) => hwnd === after) + 1).find(([, wnd]) =>
        (className === null || wnd.classInfo.className.toUpperCase() === className) && (title === null || (wnd.title ?? '').toUpperCase() === title))?.[0] ?? 0;
    };
    const findWindow = emu.apiDefs.get(`USER32.DLL:FindWindow${suffix}`)!, findOwn = findWindow.handler;
    findWindow.handler = () => findOwn(emu) || search(0, arg(0), arg(1));
    const findWindowEx = emu.apiDefs.get(`USER32.DLL:FindWindowEx${suffix}`)!, findOwnEx = findWindowEx.handler;
    findWindowEx.handler = () => findOwnEx(emu) || (arg(0) ? 0 : search(arg(1), arg(2), arg(3)));
  }
}
