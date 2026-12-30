import type { ComponentChildren } from 'preact';
import type { ControlOverlay, Emulator } from '../lib/emu/emulator';
import {
  SC_CLOSE, SC_MAXIMIZE, SC_MINIMIZE, SC_RESTORE, WM_CHILDACTIVATE, WM_SYSCOMMAND, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_SYSMENU, WS_THICKFRAME,
} from '../lib/emu/win32/types';
import { getNonClientMetrics } from '../lib/emu/win32/user32/_helpers';
import { boxesPath } from '../lib/emu/rect-list';
import type { WindowInfo } from '../lib/emu/win32/user32/types';
import { capBtnSvg, svgClose, svgMax, svgMin, svgRestore } from './win2k/Window';

export interface MdiMove { hwnd: number; startX: number; startY: number; startWndX: number; startWndY: number }
export interface MdiResize extends MdiMove { edge: string; startW: number; startH: number }

interface Props {
  ctrl: ControlOverlay;
  emuRef: { current: Emulator | null };
  move: { current: MdiMove | null };
  resize: { current: MdiResize | null };
  zIndex: number;
  children?: ComponentChildren;
}

/** Frame of a Win32 window in an MDI client. The canvas below shows what is in it, so its middle stays open. */
export function MdiWindow({ ctrl, emuRef, move, resize, zIndex, children }: Props) {
  const { bw, captionH } = getNonClientMetrics(ctrl.style, false), { width, height } = ctrl;
  const [hwnd, maximized, minimized] = [ctrl.childHwnd, ctrl.isMdiMaximized, ctrl.isMdiMinimized];
  const post = (message: number, wParam: number) => emuRef.current?.postMessage(hwnd, message, wParam, 0);
  const start = (e: PointerEvent): MdiMove | null => {
    e.preventDefault();
    const wnd = emuRef.current?.handles.get<WindowInfo>(hwnd);
    return wnd ? { hwnd, startX: e.clientX, startY: e.clientY, startWndX: wnd.x, startWndY: wnd.y } : null;
  };
  const edge = (name: string, style: Record<string, number>) => (
    <div style={{ position: 'absolute', ...style, cursor: ctrl.style & WS_THICKFRAME && !minimized ? `${name}-resize` : undefined }}
      onPointerDown={(e: PointerEvent) => {
        const at = start(e);
        if (at && ctrl.style & WS_THICKFRAME && !minimized) resize.current = { ...at, edge: name, startW: width, startH: height };
      }} />
  );
  const ring = (inset: number, border: string, color: string) => (
    <div style={{ position: 'absolute', inset: `${inset}px`, border, borderColor: color, pointerEvents: 'none' }} />
  );

  return (
    <div key={hwnd} onPointerDown={() => { if (!ctrl.isMdiActive) post(WM_CHILDACTIVATE, 0); }}
      style={{ position: 'absolute', left: `${ctrl.x}px`, top: `${ctrl.y}px`, zIndex, width: 0, height: 0 }}>
      <div style={{ position: 'absolute', width: `${width}px`, height: `${height}px`, pointerEvents: 'none', clipPath: boxesPath(ctrl.mdiVisible ?? []) }}>
        {!maximized && (
          <div style={{ pointerEvents: 'auto' }}>
            {ring(0, '1px solid', '#D4D0C8 #404040 #404040 #D4D0C8')}
            {ring(1, '1px solid', '#FFF #808080 #808080 #FFF')}
            {bw > 2 && ring(2, `${bw - 2}px solid`, '#D4D0C8')}
            {edge('n', { left: 0, right: 0, top: 0, height: bw })}
            {edge('s', { left: 0, right: 0, bottom: 0, height: bw })}
            {edge('w', { left: 0, top: 0, bottom: 0, width: bw })}
            {edge('e', { right: 0, top: 0, bottom: 0, width: bw })}
            {edge('nw', { left: 0, top: 0, width: bw * 2, height: bw })}
            {edge('ne', { right: 0, top: 0, width: bw * 2, height: bw })}
            {edge('sw', { left: 0, bottom: 0, width: bw * 2, height: bw })}
            {edge('se', { right: 0, bottom: 0, width: bw * 2, height: bw })}
            {captionH > 0 && (
              <div
                onPointerDown={(e: PointerEvent) => { move.current = start(e); }}
                onDblClick={() => post(WM_SYSCOMMAND, minimized ? SC_RESTORE : SC_MAXIMIZE)}
                style={{
                  position: 'absolute', left: `${bw}px`, right: `${bw}px`, top: `${bw}px`, height: `${captionH}px`, boxSizing: 'border-box',
                  padding: '0 2px', display: 'flex', alignItems: 'center', color: '#FFF', font: 'bold 11px/1 "Tahoma",sans-serif', userSelect: 'none',
                  background: ctrl.isMdiActive ? 'linear-gradient(to right, #0A246A, #A6CAF0)' : 'linear-gradient(to right, #808080, #C0C0C0)',
                }}
              >
                <span style={{ flex: 1, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', lineHeight: '16px' }}>{ctrl.title}</span>
                {!!(ctrl.style & WS_SYSMENU) && <>
                  {!!(ctrl.style & WS_MINIMIZEBOX) && (minimized
                    ? capBtnSvg(svgRestore, 'top 2px left 3px', () => post(WM_SYSCOMMAND, SC_RESTORE))
                    : capBtnSvg(svgMin, 'top 8px left 3px', () => post(WM_SYSCOMMAND, SC_MINIMIZE)))}
                  {!!(ctrl.style & WS_MAXIMIZEBOX) && capBtnSvg(svgMax, 'top 2px left 3px', () => post(WM_SYSCOMMAND, SC_MAXIMIZE))}
                  <span style={{ width: '2px' }} />
                  {capBtnSvg(svgClose, 'top 3px left 4px', () => post(WM_SYSCOMMAND, SC_CLOSE))}
                </>}
              </div>
            )}
          </div>
        )}
        {!minimized && (
          <div style={{ position: 'absolute', left: `${bw}px`, top: `${bw + captionH}px`, width: 0, height: 0, pointerEvents: 'auto' }}>{children}</div>
        )}
      </div>
    </div>
  );
}
