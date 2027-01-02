import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { CSSProperties, RefObject } from 'preact';
import { lockPointer } from './locked-pointer';
import { PictureHeight } from './picture-height';

/** Chrome can leave Esc to the page: then it has to be held to leave the full screen */
type KeyboardLock = { lock?: (codes: string[]) => Promise<void>; unlock?: () => void };
const keyboard = (): KeyboardLock | undefined => (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard;

/** From this many device pixels for each pixel of the picture, uneven pixels are not noticed any more */
const SHARP_FROM = 3;
const MEASURE_MS = 250;
/** A program that changes the display mode can be without the screen for a moment */
const MODE_CHANGE_MS = 500;

interface Stage { left: number; top: number; scale: number }

/** The largest place on the screen that has the proportions of the picture, of which only `shown` lines in the middle matter */
function fit(width: number, height: number, shown: number): Stage {
  const scale = Math.min(window.innerWidth / width, window.innerHeight / shown);
  return { left: (window.innerWidth - width * scale) / 2, top: (window.innerHeight - height * scale) / 2, scale };
}

/**
 * Showing one program on the whole screen, as large as its proportions allow. Only the user
 * starts this; it ends when a program that had the screen for itself goes back to a window.
 */
export function useFullScreen({ root, picture, width, height, takesScreen, focused, dialogOpen, onBeyond, held }: {
  root: RefObject<HTMLDivElement | null>;
  /** What the program draws on, if it is a canvas of its own */
  picture: RefObject<HTMLCanvasElement | null>;
  width: number;
  height: number;
  takesScreen: boolean;
  focused: boolean;
  /** Dialogs of the page need the real pointer */
  dialogOpen: boolean;
  /** The mouse moved on against an edge, by so many pixels of the program */
  onBeyond: (dx: number, dy: number) => void;
  /** Where the program believes the pointer to be, in pixels of its picture, while it holds the pointer in one place */
  held: (() => { x: number; y: number }) | null;
}): { active: boolean; toggle: () => void; movePointer: (dx: number, dy: number) => boolean; rootStyle: CSSProperties; stageStyle: CSSProperties; pictureRendering: 'pixelated' | 'auto' } {
  const [active, setActive] = useState(false);
  const [stage, setStage] = useState<Stage>({ left: 0, top: 0, scale: 1 });
  const area = useRef({ left: 0, top: 0, right: 0, bottom: 0, scale: 1 });
  const pointer = useRef<ReturnType<typeof lockPointer> | null>(null);
  const beyond = useRef(onBeyond);
  beyond.current = onBeyond;

  const enter = useCallback(async () => {
    if (!root.current?.requestFullscreen) return;
    // Asked for first: the full screen uses up the click that allows both
    void Promise.resolve(root.current.requestPointerLock?.()).catch(() => { /* at the next click */ });
    try { await root.current.requestFullscreen({ navigationUI: 'hide' }); } catch (e) { document.exitPointerLock?.(); throw e; }
    await keyboard()?.lock?.(['Escape']).catch(() => { /* Esc leaves the full screen then */ });
  }, []);
  const leave = useCallback(() => {
    if (root.current && document.fullscreenElement === root.current) void document.exitFullscreen();
  }, []);
  const movePointer = useCallback((dx: number, dy: number): boolean =>
    pointer.current?.move(dx * area.current.scale, dy * area.current.scale) ?? false, []);
  /** In a window, which the user may move */
  const windowArea = useCallback(() => {
    const canvas = picture.current;
    if (!canvas) return area.current;
    const { left, top, right, bottom, width: shown } = canvas.getBoundingClientRect();
    return area.current = { left, top, right, bottom, scale: shown / canvas.width || 1 };
  }, []);
  const toggle = useCallback(() => {
    if (document.fullscreenElement) leave();
    else enter().catch(() => { /* the browser does not allow it */ });
  }, [enter, leave]);

  useEffect(() => {
    let was = false;
    const onChange = (): void => {
      const now = !!root.current && document.fullscreenElement === root.current;
      if (was && !now) keyboard()?.unlock?.();
      setActive(was = now);
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const hadScreen = useRef(false);
  useEffect(() => {
    const had = hadScreen.current;
    hadScreen.current = takesScreen;
    if (!had || takesScreen) return;
    const timer = setTimeout(leave, MODE_CHANGE_MS);
    return () => clearTimeout(timer);
  }, [takesScreen, leave]);

  // Another program has come to the front, which could not be seen
  useEffect(() => { if (!focused) leave(); }, [focused, leave]);

  useEffect(() => {
    if (!active) return;
    const measured = new PictureHeight();
    let shown = height;
    const place = (): void => {
      const next = fit(width, height, shown), before = area.current;
      // Also the lines that are not shown: the program may count from the first of them, or from the first of its picture
      area.current = { left: next.left, top: next.top, right: next.left + width * next.scale, bottom: next.top + height * next.scale, scale: next.scale };
      pointer.current?.areaChanged(before);
      setStage(next);
    };
    place();
    window.addEventListener('resize', place);
    const timer = setInterval(() => {
      const canvas = picture.current;
      if (!canvas || canvas.width !== width || canvas.height !== height) return;
      const now = measured.measure(canvas);
      if (now === shown) return;
      shown = now;
      place();
    }, MEASURE_MS);
    return () => { clearInterval(timer); window.removeEventListener('resize', place); };
  }, [active, width, height]);

  useEffect(() => {
    if (!(active || (held && focused)) || dialogOpen || !root.current) return;
    const place = held && !active ? () => {
      const { left, top, scale } = windowArea(), { x, y } = held();
      return { x: left + x * scale, y: top + y * scale };
    } : undefined;
    const locked = pointer.current = lockPointer(root.current, place ? windowArea : () => area.current, (dx, dy) => beyond.current(dx, dy), place);
    return () => { pointer.current = null; locked.end(); };
    // The full screen keeps its lock whatever the program does
  }, [active, dialogOpen, !active && focused && held]);

  return {
    active, toggle, movePointer,
    rootStyle: active ? { background: '#000', cursor: dialogOpen ? undefined : 'none', overflow: 'hidden' } : {},
    stageStyle: active ? {
      position: 'absolute', left: `${stage.left}px`, top: `${stage.top}px`, width: `${width}px`, height: `${height}px`,
      transform: `scale(${stage.scale})`, transformOrigin: '0 0', cursor: 'var(--win2k-cursor)',
    } : { display: 'contents' },
    pictureRendering: active && stage.scale * window.devicePixelRatio < SHARP_FROM && !Number.isInteger(stage.scale) ? 'auto' : 'pixelated',
  };
}
