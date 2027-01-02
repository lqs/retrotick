import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Window, WS_CAPTION, WS_SYSMENU } from '../win2k/Window';
import { Button } from '../win2k/Button';

export const DIALOG_FONT = '11px/1 "Tahoma", "MS Sans Serif", sans-serif';
export type ParentRef = { current: HTMLDivElement | null };
export const SUNKEN = {
  border: '1px solid', borderColor: '#808080 #FFF #FFF #808080', boxShadow: 'inset 1px 1px 0 #404040, inset -1px -1px 0 #D4D0C8', boxSizing: 'border-box' as const,
};
export const FIELD = { ...SUNKEN, background: '#FFF', font: DIALOG_FONT, padding: '2px 4px', outline: 'none', height: '21px', minWidth: 0 };

/** A dialog of the system in front of the window of a program */
export function DialogFrame({ title, width, height, focused, flashTrigger, parentRef, onClose, onEnter, children }: {
  title: string; width: number; height: number; focused?: boolean; flashTrigger?: number; parentRef?: ParentRef;
  onClose: () => void; onEnter?: () => void; children: ComponentChildren;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ x: number; y: number } | undefined>();
  useLayoutEffect(() => {
    const own = ref.current?.firstElementChild?.getBoundingClientRect(), parent = parentRef?.current?.getBoundingClientRect();
    if (!own) return;
    const [x, y] = parent ? [parent.left + parent.width / 2, parent.top + parent.height / 2] : [window.innerWidth / 2, window.innerHeight / 2];
    const inside = (at: number, size: number, room: number) => Math.round(Math.max(0, Math.min(at - size / 2, room - size)));
    setPlace({ x: inside(x, own.width, window.innerWidth), y: inside(y, own.height, window.innerHeight) });
  }, []);
  // What is hidden cannot have the focus
  useLayoutEffect(() => {
    if (place && ref.current) (ref.current.querySelector<HTMLElement>('[data-first]') ?? ref.current).focus({ preventScroll: true });
  }, [!place]);
  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    if (e.key === 'Enter' && onEnter && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); onEnter(); }
  };
  return (
    <div ref={ref} tabIndex={-1} onKeyDown={onKeyDown} onKeyUp={e => e.stopPropagation()}
      style={{ position: 'fixed', left: 0, top: 0, zIndex: 10000, font: DIALOG_FONT, outline: 'none', visibility: place ? 'visible' : 'hidden' }}>
      <Window title={title} style={WS_CAPTION | WS_SYSMENU} clientW={width} clientH={height} focused={focused} flashTrigger={flashTrigger} draggable initialPos={place} onClose={onClose}>
        <div style={{ position: 'relative', width: `${width}px`, height: `${height}px` }}>{children}</div>
      </Window>
    </div>
  );
}

/** Something at a fixed place in a dialog */
export function At({ x, y, w, h, children }: { x: number; y: number; w?: number; h?: number; children: ComponentChildren }) {
  return <div style={{ position: 'absolute', left: `${x}px`, top: `${y}px`, width: w === undefined ? undefined : `${w}px`, height: h === undefined ? undefined : `${h}px` }}>{children}</div>;
}

export function PushButton({ x, y, w = 75, label, onClick, isDefault, disabled }: {
  x: number; y: number; w?: number; label: string; onClick: () => void; isDefault?: boolean; disabled?: boolean;
}) {
  return <At x={x} y={y} w={w} h={23}><div style={{ height: '100%' }} onClick={() => { if (!disabled) onClick(); }}><Button fontCSS={DIALOG_FONT} isDefault={isDefault} disabled={disabled}>{label}</Button></div></At>;
}
