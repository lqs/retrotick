import type { Emulator } from '../../emulator';
import { ERROR_INVALID_WINDOW_HANDLE, WS_CHILD, WS_DISABLED, WS_POPUP } from '../types';
import { childrenOf } from './find-window';
import type { WindowInfo } from './types';

/** What GetWindow is asked for */
const GW_HWNDFIRST = 0, GW_HWNDLAST = 1, GW_HWNDNEXT = 2, GW_HWNDPREV = 3, GW_OWNER = 4, GW_CHILD = 5, GW_ENABLEDPOPUP = 6;

export function registerWindowOrder(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');
  const window = (hwnd: number) => emu.handles.get<WindowInfo>(hwnd);
  const missing = (): number => { emu.lastError = ERROR_INVALID_WINDOW_HANDLE; return 0; };
  /** From the top down: the newest first */
  const topLevel = () => childrenOf(emu, 0).reverse();
  const ownedBy = (hwnd: number, accept: (wnd: WindowInfo) => boolean) =>
    topLevel().find(other => { const wnd = window(other); return !!wnd && wnd.parent === hwnd && wnd.visible && !!(wnd.style & WS_POPUP) && accept(wnd); });

  user32.register('GetWindow', 2, () => { // (window, relation)
    const hwnd = emu.readArg(0), relation = emu.readArg(1), wnd = window(hwnd);
    if (relation === GW_CHILD) return hwnd ? childrenOf(emu, hwnd)[0] ?? 0 : topLevel()[0] ?? 0;
    if (!wnd) return missing();
    const isChild = !!(wnd.style & WS_CHILD);
    if (relation === GW_OWNER) return isChild ? 0 : wnd.parent;
    if (relation === GW_ENABLEDPOPUP) return ownedBy(hwnd, popup => !(popup.style & WS_DISABLED)) ?? hwnd;
    const siblings = isChild ? childrenOf(emu, wnd.parent) : topLevel(), at = siblings.indexOf(hwnd);
    switch (relation) {
      case GW_HWNDFIRST: return siblings[0] ?? 0;
      case GW_HWNDLAST: return siblings[siblings.length - 1] ?? 0;
      case GW_HWNDNEXT: return at < 0 ? 0 : siblings[at + 1] ?? 0;
      case GW_HWNDPREV: return at < 0 ? 0 : siblings[at - 1] ?? 0;
      default: return 0;
    }
  });
  user32.register('GetTopWindow', 1, () => (emu.readArg(0) ? childrenOf(emu, emu.readArg(0)) : topLevel())[0] ?? 0);
  user32.register('GetLastActivePopup', 1, () => {
    const hwnd = emu.readArg(0);
    return ownedBy(hwnd, popup => popup.hwnd === emu.activeWindow) ?? ownedBy(hwnd, () => true) ?? hwnd;
  });
}
