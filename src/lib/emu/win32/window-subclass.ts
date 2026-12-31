import type { Emulator } from '../emulator';
import type { WindowInfo } from './user32/types';
import { WM_NCDESTROY } from './types';

interface Subclass { procedure: number; id: number; data: number }
/** The procedures put before that of a window; `running` holds the places of those that have been called and not returned */
interface Chain { original: number; subclasses: Subclass[]; running: number[] }

/** SetWindowSubclass and its companions: the procedure set last runs first */
export function registerWindowSubclass(emu: Emulator): void {
  const comctl32 = emu.registerDll('COMCTL32.DLL');
  const chains = new Map<number, Chain>();
  let entry = 0;

  type Message = [hwnd: number, message: number, wParam: number, lParam: number];
  const message = () => [0, 1, 2, 3].map(i => emu.readArg(i)) as Message;

  const callAt = (chain: Chain, place: number, args: Message, ended = () => {}): number | undefined => {
    const subclass = chain.subclasses[place];
    if (!subclass) return emu.tailCallWndProc(chain.original, ...args, result => { ended(); return result; });
    chain.running.push(place);
    return emu.tailCall(subclass.procedure, [...args, subclass.id, subclass.data], result => { chain.running.pop(); ended(); return result; });
  };
  const windowProcedure = (): number | undefined => {
    const args = message(), chain = chains.get(args[0]);
    if (!chain) return emu.defWindowProc?.(true, ...args) ?? 0;
    return callAt(chain, chain.subclasses.length - 1, args, () => { if (args[1] === WM_NCDESTROY) chains.delete(args[0]); });
  };

  const find = (chain: Chain | undefined, procedure: number, id: number) =>
    chain?.subclasses.findIndex(subclass => subclass.procedure === procedure && subclass.id === id) ?? -1;

  comctl32.register('SetWindowSubclass', 4, () => { // (window, procedure, id, data)
    const [hwnd, procedure, id, data] = message(), wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!wnd || !procedure) return 0;
    let chain = chains.get(hwnd);
    if (!chain?.subclasses.length) {
      entry ||= emu._kernelMakeComThunk!('window subclass', 16, windowProcedure);
      // These procedures get their messages as Unicode
      const original = wnd.wndProc === emu._builtinWndProcA ? 0 : wnd.wndProc;
      chain = { original: original || emu._builtinWndProcW, subclasses: [], running: chain?.running ?? [] };
      chains.set(hwnd, chain);
      wnd.wndProc = entry;
    }
    const known = chain.subclasses[find(chain, procedure, id)];
    if (known) known.data = data; else chain.subclasses.push({ procedure, id, data });
    return 1;
  });
  comctl32.register('GetWindowSubclass', 4, () => { // (window, procedure, id, address for the data)
    const [hwnd, procedure, id, address] = message(), chain = chains.get(hwnd), place = find(chain, procedure, id);
    if (address) emu.memory.writeU32(address, place < 0 ? 0 : chain!.subclasses[place].data);
    return place < 0 ? 0 : 1;
  });
  comctl32.register('RemoveWindowSubclass', 3, () => { // (window, procedure, id)
    const [hwnd, procedure, id] = message(), chain = chains.get(hwnd), place = find(chain, procedure, id);
    if (!chain || place < 0) return 0;
    chain.subclasses.splice(place, 1);
    chain.running = chain.running.map(at => (at > place ? at - 1 : at));
    const wnd = emu.handles.get<WindowInfo>(hwnd);
    if (!chain.subclasses.length && wnd?.wndProc === entry) {
      wnd.wndProc = chain.original === emu._builtinWndProcW ? 0 : chain.original;
      if (!chain.running.length) chains.delete(hwnd);
    }
    return 1;
  });
  comctl32.register('DefSubclassProc', 4, () => {
    const args = message(), chain = chains.get(args[0]);
    if (!chain) return emu.defWindowProc?.(true, ...args) ?? 0;
    return callAt(chain, (chain.running[chain.running.length - 1] ?? 0) - 1, args);
  });
}
