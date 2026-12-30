import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { Emulator, PopupMenu } from '../lib/emu/emulator';
import type { WindowInfo } from '../lib/emu/win32/user32/index';
import type { MenuItem } from '../lib/pe/types';
import { clientOrigin } from '../lib/emu/win32/user32/_helpers';
import { maximizedMdiChild } from '../lib/emu/win32/user32/mdi-client';
import { MenuDropdown } from './win2k/MenuBar';

/** Programs ask what is selected before they open their Edit menu */
export function noteTextSelections(emu: Emulator): void {
  for (const [, wnd] of emu.handles.findByType<WindowInfo>('window')) {
    if (!wnd.domInput || wnd.classInfo?.className?.toUpperCase() !== 'EDIT') continue;
    wnd.editSelStart = wnd.domInput.selectionStart ?? 0;
    wnd.editSelEnd = wnd.domInput.selectionEnd ?? 0;
  }
}

/** The menus of a Win32 program, which it may change at any time */
export function useProgramMenus(emuRef: { current: Emulator | null }) {
  /** Items of the menu bar; null for programs whose menus come from their resources */
  const [bar, setBar] = useState<MenuItem[] | null>(null);
  /** Window of an MDI program that fills the main window, or 0 */
  const [maximizedChild, setMaximizedChild] = useState(0);
  const [popup, setPopup] = useState<PopupMenu | null>(null);
  const frame = useRef(0);

  const refresh = useCallback(() => {
    frame.current = 0;
    const emu = emuRef.current;
    if (!emu || emu.isNE) return;
    setBar(emu.menuBarOf(emu.mainWindow));
    setMaximizedChild(maximizedMdiChild(emu, emu.mainWindow));
  }, [emuRef]);

  /** Programs change menus item by item: show the result once */
  const update = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(refresh);
  }, [refresh]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const attach = useCallback((emu: Emulator) => {
    setBar(null);
    emu.onMenuChanged = update;
    emu.onPopupMenu = setPopup;
  }, [update]);

  const openMenu = useCallback((handle: number, index: number) => {
    const emu = emuRef.current;
    if (!emu?.mainWindow) return;
    noteTextSelections(emu);
    emu.initMenuPopup(emu.mainWindow, handle, index, emu.handles.get<WindowInfo>(emu.mainWindow)?.hMenu ?? 0);
    refresh();
  }, [emuRef, refresh]);

  const openSubmenu = useCallback((handle: number, index: number) => {
    const emu = emuRef.current;
    if (!emu?.mainWindow) return;
    emu.initMenuPopup(emu.mainWindow, handle, index);
    refresh();
  }, [emuRef, refresh]);

  const close = useCallback((id: number) => {
    setPopup(null);
    popup?.onDone(id);
  }, [popup]);

  useEffect(() => {
    if (!popup) return;
    const dismiss = () => close(0);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); dismiss(); } };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [popup, close]);

  const popupElement = (): preact.JSX.Element | null => {
    const emu = emuRef.current, canvas = emu?.canvas;
    if (!popup || !emu || !(canvas instanceof HTMLCanvasElement)) return null;
    const box = canvas.getBoundingClientRect(), origin = clientOrigin(emu, emu.handles.get<WindowInfo>(emu.mainWindow));
    // The item chosen last closes the menu as well, which must not count as giving up
    let chosen = 0;
    return (
      <MenuDropdown
        items={popup.items} x={box.left + popup.x - origin.x} y={box.top + popup.y - origin.y}
        onCommand={id => { chosen = id; }} onClose={() => close(chosen)} onOpenSubmenu={popup.onOpen}
      />
    );
  };

  return { bar, maximizedChild, update, attach, openMenu, openSubmenu, popupElement };
}
