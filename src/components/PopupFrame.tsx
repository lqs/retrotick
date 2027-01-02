import { invalidate } from '../lib/emu/update-area';
import { fitWindowCanvas } from '../lib/emu/emu-window';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Emulator, PopupWindow } from '../lib/emu/emulator';
import type { WindowInfo } from '../lib/emu/win32/user32/index';
import {
  SC_CLOSE, WM_LBUTTONUP, WM_MOUSEMOVE, WM_NULL,
  WM_RBUTTONUP, WM_SYSCOMMAND, WS_DISABLED,
} from '../lib/emu/win32/types';
import { renderControlOverlay } from './ControlOverlay';
import { postPointerMessage, pressMessage, postWheelMessage } from './surface-input';
import { Window } from './win2k/Window';

/** A top-level window other than the main one, with its own surface. */
export function PopupFrame({ popup, emuRef, originX, originY, focused, lang }: {
  popup: PopupWindow;
  emuRef: { current: Emulator | null };
  /** Emulated position of the main window, which this frame is placed relative to */
  originX: number;
  originY: number;
  focused: boolean;
  lang?: string;
}) {
  const [pressedControl, setPressedControl] = useState<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { hwnd, clientW, clientH } = popup;
  const emu = emuRef.current;

  // The control and input code addresses emu.mainWindow; give it this window instead
  const view = useMemo(() => ({
    current: emu && new Proxy(emu, {
      get(target, prop) {
        if (prop === 'mainWindow') return hwnd;
        if (prop === 'notifyControlOverlays') return () => emu.notifyControlOverlays(); // about all windows, as they really are
        return target[prop as keyof Emulator];
      },
    }),
  }), [emu, hwnd]);

  useLayoutEffect(() => {
    const wnd = emu?.handles.get<WindowInfo>(hwnd);
    const canvas = canvasRef.current;
    if (!emu || !wnd || !canvas) return;
    const isNew = wnd.domCanvas !== canvas;
    wnd.domCanvas = canvas;
    if (!fitWindowCanvas(emu, wnd, clientW, clientH) && !isNew) return; // it got its size along with the window
    invalidate(wnd, null, true);
    emu.postMessage(hwnd, WM_NULL, 0, 0); // wake GetMessage so it paints
  }, [emu, hwnd, clientW, clientH]);

  useLayoutEffect(() => {
    const wnd = emu?.handles.get<WindowInfo>(hwnd), canvas = canvasRef.current;
    return () => { if (wnd && wnd.domCanvas === canvas) wnd.domCanvas = undefined; };
  }, [emu, hwnd]);

  const post = useCallback((e: PointerEvent, msg: number) => {
    if (view.current && canvasRef.current) postPointerMessage(view.current, canvasRef.current, e, msg);
  }, [view]);

  const startDrag = (e: PointerEvent) => {
    if ((e.target as HTMLElement).closest('span[style*="border"]')) return;
    const wnd = emu?.handles.get<WindowInfo>(hwnd);
    if (!emu || !wnd) return;
    e.preventDefault();
    const { x, y } = wnd, box = canvasRef.current?.getBoundingClientRect();
    const scale = box?.width ? box.width / clientW : 1; // on the full screen
    const move = (ev: PointerEvent) => {
      wnd.x = Math.round(x + (ev.clientX - e.clientX) / scale);
      wnd.y = Math.round(y + (ev.clientY - e.clientY) / scale);
      emu.notifyControlOverlays();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const disabled = !!(popup.style & WS_DISABLED);
  return (
    <div style={{ position: 'absolute', left: `${popup.x - originX}px`, top: `${popup.y - originY}px`, zIndex: 200, pointerEvents: disabled ? 'none' : 'auto' }}>
      <div style={{ display: 'contents' }} onWheel={(e) => { if (view.current && canvasRef.current) postWheelMessage(view.current, e.currentTarget, canvasRef.current, e); }}>
      <Window
        title={popup.title}
        style={popup.style}
        clientW={clientW}
        clientH={clientH}
        focused={focused && !disabled}
        seeThrough={popup.seeThrough}
        clientBg={popup.borderless && !popup.seeThrough ? '#000' : undefined}
        borderless={popup.borderless}
        clip={popup.clip}
        lang={lang}
        onTitleBarMouseDown={startDrag}
        onClose={() => emu?.postMessage(hwnd, WM_SYSCOMMAND, SC_CLOSE, 0)}
      >
        <canvas
          ref={canvasRef}
          style={{ display: 'block', position: 'relative', zIndex: 0, imageRendering: 'pixelated', touchAction: 'none' }}
          onPointerDown={(e) => {
            e.preventDefault();
            if (!document.pointerLockElement) e.currentTarget.setPointerCapture(e.pointerId);
            if (e.button === 0 || e.button === 2) post(e, pressMessage(e));
          }}
          onPointerMove={(e) => post(e, WM_MOUSEMOVE)}
          onPointerUp={(e) => {
            if (e.button === 0) post(e, WM_LBUTTONUP);
            else if (e.button === 2) post(e, WM_RBUTTONUP);
          }}
          onContextMenu={(e) => e.preventDefault()}
        />
        {popup.controls.map(ctrl => renderControlOverlay(ctrl, view, setPressedControl, pressedControl))}
      </Window>
      </div>
    </div>
  );
}
