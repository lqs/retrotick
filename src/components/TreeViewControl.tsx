import { useLayoutEffect, useRef } from 'preact/hooks';
import type { Emulator } from '../lib/emu/emulator';
import * as TV from '../lib/emu/win32/tree-view-constants';
import { WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_RBUTTONDBLCLK, WM_RBUTTONDOWN, WM_RBUTTONUP, WS_DISABLED } from '../lib/emu/win32/types';
import { endEdit, treeOf } from '../lib/emu/win32/user32/tree-view';
import type { TreeRow, TreeView } from '../lib/emu/win32/user32/tree-view-input';
import type { WindowInfo } from '../lib/emu/win32/user32/types';
import { mouseKeys } from './surface-input';

const LINE_WIDTH = 1, BUTTON_SIZE = 9, DOUBLE_CLICK_MS = 500, DOUBLE_CLICK_DISTANCE = 4;
const rgb = (color: number | undefined, other: string): string => (color === undefined ? other : `rgb(${color & 0xFF},${color >> 8 & 0xFF},${color >> 16 & 0xFF})`);
const dots = (color: string): string => `repeating-conic-gradient(${color} 0 25%, transparent 0 50%) 0 0 / 2px 2px`;
/** When and where a button was last pressed, for double clicks */
let lastPress = { hwnd: 0, button: -1, at: 0, x: 0, y: 0 };

/** A tree view: the page draws it and hands mouse messages to the control */
export function TreeViewControl({ view, hwnd, style, width, emuRef, place, background, color }: {
  view: TreeView; hwnd: number; style: number; width: number; emuRef: { current: Emulator | null };
  place: Record<string, string | number | undefined>; background?: string; color?: string;
}) {
  const box = useRef<HTMLDivElement>(null), own = useRef(0);
  const find = () => emuRef.current?.handles.get<WindowInfo>(hwnd) ?? null;
  useLayoutEffect(() => {
    if (box.current && box.current.scrollTop !== view.top) { own.current = view.top; box.current.scrollTop = view.top; }
  }, [view.top, view.height]);

  const send = (e: PointerEvent, message: number) => {
    const emu = emuRef.current, element = box.current;
    if (!emu || !element || style & WS_DISABLED) return;
    const corner = element.getBoundingClientRect(), scale = corner.width / element.offsetWidth || 1;
    const x = Math.floor((e.clientX - corner.left) / scale) - element.clientLeft, y = Math.floor((e.clientY - corner.top) / scale) - element.clientTop;
    emu.pointer = { hwnd, x, y };
    emu.postMessage(hwnd, message, mouseKeys(e), ((y & 0xFFFF) << 16 | x & 0xFFFF) >>> 0);
    return { x, y };
  };
  const press = (e: PointerEvent) => {
    const element = box.current;
    if (!element || (e.target as HTMLElement).tagName === 'INPUT' || (e.button !== 0 && e.button !== 2)) return;
    const corner = element.getBoundingClientRect();
    if (e.clientX - corner.left >= element.clientLeft + element.clientWidth || e.clientY - corner.top >= element.clientTop + element.clientHeight) return; // the scroll bars
    e.preventDefault();
    const { hwnd: before, button, at, x, y } = lastPress, now = performance.now();
    const twice = before === hwnd && button === e.button && now - at < DOUBLE_CLICK_MS && Math.max(Math.abs(e.clientX - x), Math.abs(e.clientY - y)) < DOUBLE_CLICK_DISTANCE;
    lastPress = { hwnd, button: twice ? -1 : e.button, at: now, x: e.clientX, y: e.clientY };
    element.setPointerCapture(e.pointerId);
    send(e, e.button ? twice ? WM_RBUTTONDBLCLK : WM_RBUTTONDOWN : twice ? WM_LBUTTONDBLCLK : WM_LBUTTONDOWN);
  };

  const lines = dots(rgb(view.lineColor, '#808080')), atRoot = style & TV.TVS_LINESATROOT ? 1 : 0, back = rgb(view.background, background ?? '#FFF');
  const active = view.focused || !!(style & TV.TVS_SHOWSELALWAYS);
  const row = (one: TreeRow) => {
    const { places, goesOn, state } = one, middle = Math.floor(one.height / 2), selected = !!(state & TV.TVIS_SELECTED) && active, dropped = !!(state & TV.TVIS_DROPHILITED);
    const marked = dropped || selected, highlight = dropped || view.focused ? '#0A246A' : '#D4D0C8', full = style & TV.TVS_FULLROWSELECT && !(style & TV.TVS_HASLINES);
    const lineAt = places.button + Math.floor(view.indent / 2), hasLine = style & TV.TVS_HASLINES && places.button >= 0;
    const at = (left: number, top: number, w: number, h: number) => ({ position: 'absolute' as const, left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${h}px` });
    return (
      <div key={one.id} style={{ position: 'absolute', left: 0, right: 0, top: `${one.top}px`, height: `${one.height}px`, background: full && marked ? highlight : undefined }}>
        {hasLine ? <>
          {goesOn.slice(0, -1).map((on, level) => (on && level + atRoot > 0 ? <div key={level} style={{ ...at((level + atRoot - 1) * view.indent + Math.floor(view.indent / 2), 0, LINE_WIDTH, one.height), background: lines }} /> : null))}
          <div style={{ ...at(lineAt, one.first ? middle : 0, LINE_WIDTH, goesOn[goesOn.length - 1] ? one.height - (one.first ? middle : 0) : one.first ? 0 : middle), background: lines }} />
          <div style={{ ...at(lineAt, middle, places.state - lineAt, LINE_WIDTH), background: lines }} />
        </> : null}
        {style & TV.TVS_HASBUTTONS && one.open !== undefined && places.button >= 0 ? (
          <svg width={BUTTON_SIZE} height={BUTTON_SIZE} style={at(lineAt - 4, middle - 4, BUTTON_SIZE, BUTTON_SIZE)} shapeRendering="crispEdges">
            <path d="M0 0h9v9h-9z" fill="#808080" /><path d="M1 1h7v7h-7z" fill="#FFF" /><path d={one.open ? 'M2 4h5v1h-5z' : 'M2 4h5v1h-5zM4 2h1v5h-1z'} />
          </svg>
        ) : null}
        {one.statePicture && <img src={one.statePicture} draggable={false} style={{ position: 'absolute', left: `${places.state}px`, top: '50%', transform: 'translateY(-50%)', imageRendering: 'pixelated' }} />}
        {one.checked !== undefined && (
          <svg width={13} height={13} style={at(places.state + 1, middle - 6, 13, 13)} shapeRendering="crispEdges">
            <path d="M1 1h11v11h-11z" fill="#FFF" stroke="#000" strokeWidth="1" transform="translate(.5 .5) scale(.92)" />
            {one.checked && <path d="M3 5v3l2 2 5-5v-3l-5 5z" />}
          </svg>
        )}
        {[one.picture, one.overlay].map((src, i) => src && (
          <img key={i} src={src} draggable={false} style={{ position: 'absolute', left: `${places.icon}px`, top: '50%', transform: 'translateY(-50%)', imageRendering: 'pixelated', opacity: state & TV.TVIS_CUT ? 0.5 : 1 }} />
        ))}
        {view.editing === one.id ? (
          <input
            ref={input => { const wnd = find(); if (wnd) wnd.domInput = input ?? undefined; if (input && document.activeElement !== input) { input.focus(); input.select(); } }}
            defaultValue={one.text} spellcheck={false}
            style={{ position: 'absolute', left: `${places.label}px`, top: 0, width: `${Math.max(40, places.end - places.label + 20)}px`, height: '100%', boxSizing: 'border-box', border: '1px solid #000', padding: '0 1px', font: 'inherit', outline: 'none' }}
            onKeyDown={e => {
              e.stopPropagation();
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key === 'Escape') { const wnd = find(); if (wnd && emuRef.current) endEdit(emuRef.current, wnd, null); }
            }}
            onBlur={e => { const wnd = find(); if (wnd && emuRef.current && treeOf(wnd).editing === one.id) endEdit(emuRef.current, wnd, e.currentTarget.value); }}
          />
        ) : (
          <span style={{
            position: 'absolute', left: `${places.label}px`, top: 0, height: '100%', lineHeight: `${one.height}px`, padding: '0 2px', whiteSpace: 'pre',
            fontWeight: state & TV.TVIS_BOLD ? 'bold' : undefined, background: marked ? highlight : undefined, color: marked && highlight === '#0A246A' ? '#FFF' : undefined,
          }}>{one.text}</span>
        )}
      </div>
    );
  };

  return (
    <div
      ref={box}
      style={{
        ...place, boxSizing: 'border-box', background: back, color: rgb(view.color, color ?? '#000'), font: view.font, userSelect: 'none', touchAction: 'pan-y', cursor: 'var(--win2k-cursor)',
        overflow: style & TV.TVS_NOSCROLL ? 'hidden' : 'auto', opacity: style & WS_DISABLED ? 0.6 : undefined,
      }}
      onPointerDown={press}
      onPointerMove={e => { if (e.buttons) send(e, WM_MOUSEMOVE); }}
      onPointerUp={e => { if (e.button === 0) send(e, WM_LBUTTONUP); else if (e.button === 2) send(e, WM_RBUTTONUP); }}
      onContextMenu={e => e.preventDefault()}
      onScroll={e => { const wnd = find(); if (wnd) Object.assign(treeOf(wnd), { top: e.currentTarget.scrollTop, left: e.currentTarget.scrollLeft }); }}
    >
      <div style={{ position: 'relative', height: `${view.height}px`, width: `${Math.max(0, ...view.rows.map(({ places }) => places.end))}px`, minWidth: '100%', maxWidth: style & TV.TVS_NOSCROLL ? `${width}px` : undefined }}>
        {view.rows.map(row)}
        {view.mark && <div style={{ position: 'absolute', left: `${view.mark.left}px`, right: 0, top: `${view.mark.top - 1}px`, height: '2px', background: rgb(view.mark.color, '#000') }} />}
      </div>
    </div>
  );
}
