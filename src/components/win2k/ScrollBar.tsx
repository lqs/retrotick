import { useEffect, useRef, useState } from 'preact/hooks';

const BUTTON = 16, MIN_THUMB = 8;
const REPEAT_DELAY_MS = 300, REPEAT_MS = 50;
// SB_*
const LINE_BACK = 0, LINE_ON = 1, PAGE_BACK = 2, PAGE_ON = 3, THUMB_DROP = 4, THUMB_MOVE = 5, END = 8;

const RAISED = {
  background: '#D4D0C8', border: '1px solid', borderColor: '#FFF #404040 #404040 #FFF',
  boxShadow: 'inset 1px 1px 0 #D4D0C8, inset -1px -1px 0 #808080', boxSizing: 'border-box',
} as const;

function Arrow({ glyph, isVert, disabled, onPress }: { glyph: string; isVert: boolean; disabled: boolean; onPress: (e: PointerEvent) => void }) {
  return (
    <div onPointerDown={onPress} style={{
      ...RAISED, ...(isVert ? { width: '100%', height: `${BUTTON}px` } : { height: '100%', width: `${BUTTON}px` }),
      display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
      font: '8px/1 sans-serif', color: disabled ? '#808080' : '#000', textShadow: disabled ? '1px 1px 0 #FFF' : undefined,
    }}>
      {glyph}
    </div>
  );
}

export function ScrollBar({ isVert, min = 0, max = 0, page = 0, pos = 0, length = 0, disabled = false, onScroll }: {
  isVert: boolean;
  min?: number; max?: number; page?: number; pos?: number;
  /** Length of the whole bar in pixels */
  length?: number;
  disabled?: boolean;
  onScroll?: (code: number, position: number) => void;
}) {
  const [dragged, setDragged] = useState<number | null>(null);
  const timer = useRef(0);
  const stopRepeat = () => { clearTimeout(timer.current); timer.current = 0; };
  useEffect(() => stopRepeat, []);

  const button = Math.min(BUTTON, Math.floor(length / 2)), track = Math.max(0, length - 2 * button);
  const last = Math.max(min, max - Math.max(0, page - 1)), range = max - min + 1;
  const thumb = page > 0 ? Math.max(MIN_THUMB, Math.round(track * page / range)) : BUTTON;
  const shown = !disabled && last > min && thumb <= track;
  const offset = dragged ?? (shown ? Math.round((track - thumb) * (Math.min(pos, last) - min) / (last - min)) : 0);
  const along = (e: PointerEvent) => isVert ? e.clientY : e.clientX;

  /** Scroll now, and again and again until the button is released */
  const press = (code: number) => (e: PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (disabled || e.button !== 0) return;
    const repeat = (wait: number) => { onScroll?.(code, 0); timer.current = window.setTimeout(() => repeat(REPEAT_MS), wait); };
    repeat(REPEAT_DELAY_MS);
    window.addEventListener('pointerup', () => { stopRepeat(); onScroll?.(END, 0); }, { once: true });
  };

  const drag = (e: PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.button !== 0) return;
    const start = along(e) - offset;
    const at = (ev: PointerEvent) => Math.min(Math.max(0, along(ev) - start), track - thumb);
    const position = (ev: PointerEvent) => min + Math.round(at(ev) * (last - min) / Math.max(1, track - thumb));
    const move = (ev: PointerEvent) => { setDragged(at(ev)); onScroll?.(THUMB_MOVE, position(ev)); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', ev => {
      window.removeEventListener('pointermove', move);
      setDragged(null);
      onScroll?.(THUMB_DROP, position(ev));
      onScroll?.(END, 0);
    }, { once: true });
  };

  return (
    <div style={{
      width: '100%', height: '100%', display: 'flex', flexDirection: isVert ? 'column' : 'row', touchAction: 'none', userSelect: 'none',
      background: 'repeating-conic-gradient(#D4D0C8 0% 25%, #FFF 0% 50%) 0 0/2px 2px',
    }}>
      <Arrow glyph={isVert ? '\u25B2' : '\u25C4'} isVert={isVert} disabled={disabled} onPress={press(LINE_BACK)} />
      <div style={{ flex: 1, position: 'relative' }} onPointerDown={(e: PointerEvent) => {
        const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
        press(along(e) - (isVert ? box.top : box.left) < offset ? PAGE_BACK : PAGE_ON)(e);
      }}>
        {shown && <div onPointerDown={drag} style={{
          ...RAISED, position: 'absolute',
          ...(isVert ? { left: 0, right: 0, top: `${offset}px`, height: `${thumb}px` } : { top: 0, bottom: 0, left: `${offset}px`, width: `${thumb}px` }),
        }} />}
      </div>
      <Arrow glyph={isVert ? '\u25BC' : '\u25BA'} isVert={isVert} disabled={disabled} onPress={press(LINE_ON)} />
    </div>
  );
}
