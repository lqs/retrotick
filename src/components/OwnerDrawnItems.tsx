import { useLayoutEffect, useRef } from 'preact/hooks';
import type { ControlOverlay, Emulator } from '../lib/emu/emulator';
import { LB_DRAWITEMS } from '../lib/emu/win32/user32/owner-drawn-list';
import type { WindowInfo } from '../lib/emu/win32/user32/index';

const EDGES = 4;

/** What the program draws for the items of a list box, behind the items themselves */
export function OwnerDrawnItems({ ctrl, emu, itemHeight }: { ctrl: ControlOverlay; emu: Emulator; itemHeight: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const hwnd = ctrl.childHwnd, wnd = emu.handles.get<WindowInfo>(hwnd);
  const width = Math.max(1, ctrl.width - EDGES), height = Math.max(1, (ctrl.lbItems?.length ?? 0) * itemHeight);

  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!wnd || !canvas) return;
    wnd.domCanvas = canvas;
    return () => { if (wnd.domCanvas === canvas) wnd.domCanvas = undefined; };
  }, [wnd]);
  useLayoutEffect(() => {
    if (ref.current) Object.assign(ref.current, { width, height });
  }, [width, height]);
  const shown = [wnd?.lbItemData, ctrl.lbItems, ctrl.lbSelectedIndex, ctrl.lbSelectedIndices].join('|');
  useLayoutEffect(() => { emu.postMessage(hwnd, LB_DRAWITEMS, 0, 0); }, [emu, hwnd, width, height, shown]);

  return <canvas ref={ref} style={{ position: 'absolute', left: 0, top: 0, imageRendering: 'pixelated', pointerEvents: 'none' }} />;
}
