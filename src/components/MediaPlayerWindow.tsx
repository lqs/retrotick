import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Window, WS_CAPTION, WS_SYSMENU, WS_MINIMIZEBOX, WS_THICKFRAME } from './win2k/Window';
import { Button } from './win2k/Button';
import { Trackbar } from './win2k/Trackbar';
import { FileDialog, type FileDialogResult } from './win2k/FileDialog';
import { MEDIA_ICON_16, FOLDER_ICON_16 } from './win2k/file-icons';
import { DefaultFileManager } from '../lib/emu/file-manager';
import { getFile, listFileMetadata } from '../lib/file-store';
import { MEDIA_PATTERN } from '../lib/media/media-files';
import { openMedia, type Playback } from '../lib/media/playback';
import { t } from '../lib/regional-settings';

const FONT = '11px/1 "Tahoma", "MS Sans Serif", sans-serif';
const WIDTH = 340, CONTROLS_HEIGHT = 64, MIN_PICTURE_HEIGHT = 60;
/** What the frame and the taskbar take from the page */
const AROUND_WIDTH = 24, AROUND_HEIGHT = 80;
const TBS_NOTICKS = 0x10;
/** Trackbar: what lies beside the way of its thumb, and the thumb */
const TRACK_MARGIN = 8, THUMB_WIDTH = 11;
const SKIP_MS = 5000, VOLUME_STEP = 0.05;
const VOLUME_KEY = 'media-volume', DEFAULT_VOLUME = 0.8;

export interface MediaFile { name: string; data: ArrayBuffer }

interface Props {
  file: MediaFile | null;
  ensureAudioContext: () => AudioContext;
  onOpen: (file: MediaFile) => void;
  onClose: () => void;
  onFocus: () => void;
  onMinimize: () => void;
  zIndex: number;
  focused: boolean;
  minimized: boolean;
}

function Slider({ label, width, value, disabled, onChange, onRelease }: {
  label: string; width: number; value: number; disabled?: boolean;
  onChange: (value: number) => void; onRelease?: (value: number) => void;
}) {
  const held = useRef(false);
  const at = (e: PointerEvent): number => {
    const { left } = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - left - TRACK_MARGIN - THUMB_WIDTH / 2) / (width - TRACK_MARGIN * 2 - THUMB_WIDTH)));
  };
  const release = (e: PointerEvent): void => { if (held.current) { held.current = false; onRelease?.(at(e)); } };
  return (
    <div
      role="slider" aria-label={label} title={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}
      style={{ width, height: 25, flexShrink: 0, touchAction: 'none', pointerEvents: disabled ? 'none' : undefined }}
      onPointerDown={e => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); held.current = true; onChange(at(e)); }}
      onPointerMove={e => { if (held.current) onChange(at(e)); }}
      onPointerUp={release}
      onPointerCancel={release}
    >
      <Trackbar style={TBS_NOTICKS} width={width} height={25} pos={value} max={1} />
    </div>
  );
}

function IconButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: ComponentChildren }) {
  return (
    <div title={label} aria-label={label} style={{ width: 26, height: 23, flexShrink: 0 }} onClick={() => { if (!disabled) onClick(); }}>
      <Button fontCSS={FONT} disabled={disabled}>
        <svg width="16" height="16" viewBox="0 0 16 16" style={{ display: 'block', margin: '0 auto', opacity: disabled ? 0.4 : 1 }}>{children}</svg>
      </Button>
    </div>
  );
}

const clock = (ms: number): string => {
  const seconds = Math.floor(ms / 1000), hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60;
  const rest = `${hours ? String(minutes).padStart(2, '0') : minutes}:${String(seconds % 60).padStart(2, '0')}`;
  return hours ? `${hours}:${rest}` : rest;
};

const middle = (w: number, h: number) => ({ x: Math.max(0, (window.innerWidth - w) / 2), y: Math.max(0, (window.innerHeight - h - AROUND_HEIGHT) / 2) });

function savedVolume(): number {
  const saved = parseFloat(localStorage.getItem(VOLUME_KEY) ?? '');
  return saved >= 0 && saved <= 1 ? saved : DEFAULT_VOLUME;
}

export function MediaPlayerWindow({ file, ensureAudioContext, onOpen, onClose, onFocus, onMinimize, zIndex, focused, minimized }: Props) {
  const [playback, setPlayback] = useState<Playback | null>(null);
  const [failed, setFailed] = useState(false);
  const [state, setState] = useState({ time: 0, duration: 0, playing: false });
  const [dragged, setDragged] = useState<number | null>(null);
  const [volume, setVolume] = useState(savedVolume);
  const [client, setClient] = useState({ w: WIDTH, h: CONTROLS_HEIGHT });
  const [place, setPlace] = useState(() => middle(WIDTH, CONTROLS_HEIGHT));
  const [choosing, setChoosing] = useState(false);
  const root = useRef<HTMLDivElement>(null), screen = useRef<HTMLDivElement>(null);
  const volumeNow = useRef(volume);
  const drag = useRef<{ edge: string | null; x: number; y: number; place: typeof place; client: typeof client } | null>(null);

  useEffect(() => {
    if (!file) return;
    let current = true, opened: Playback | null = null;
    setFailed(false);
    openMedia(ensureAudioContext(), file.data).then(media => {
      if (!current) { media?.close(); return; }
      opened = media;
      setPlayback(media);
      setFailed(!media);
      const { size } = media ?? {};
      const scale = size ? Math.min(1, (window.innerWidth - AROUND_WIDTH) / size.width, (window.innerHeight - AROUND_HEIGHT - CONTROLS_HEIGHT) / size.height) : 1;
      const next = size ? { w: Math.max(WIDTH, Math.round(size.width * scale)), h: Math.round(size.height * scale) + CONTROLS_HEIGHT } : { w: WIDTH, h: CONTROLS_HEIGHT };
      setClient(next);
      if (size) setPlace(middle(next.w, next.h));
      media?.setVolume(volumeNow.current);
      media?.play();
    });
    return () => { current = false; opened?.close(); setPlayback(null); };
  }, [file, ensureAudioContext]);

  useEffect(() => {
    const view = playback?.view;
    if (!view) return;
    Object.assign(view.style, { width: '100%', height: '100%', objectFit: 'contain', display: 'block' });
    screen.current?.replaceChildren(view);
    return () => view.remove();
  }, [playback]);

  useEffect(() => {
    if (!playback) { setState({ time: 0, duration: 0, playing: false }); return; }
    let request = 0;
    const show = (): void => {
      playback.refresh();
      const next = { time: playback.timeMs, duration: playback.durationMs, playing: playback.playing };
      setState(old => (old.time === next.time && old.duration === next.duration && old.playing === next.playing ? old : next));
      request = requestAnimationFrame(show);
    };
    show();
    return () => cancelAnimationFrame(request);
  }, [playback]);

  useEffect(() => { if (focused && !choosing) root.current?.focus({ preventScroll: true }); }, [focused, choosing]);

  useEffect(() => {
    const move = (e: PointerEvent): void => {
      const d = drag.current;
      if (!d) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (d.edge === null) { setPlace({ x: d.place.x + dx, y: d.place.y + dy }); return; }
      const west = d.edge.includes('w'), north = d.edge.includes('n');
      const w = Math.max(WIDTH, d.client.w + (west ? -dx : d.edge.includes('e') ? dx : 0));
      const h = Math.max(CONTROLS_HEIGHT + MIN_PICTURE_HEIGHT, d.client.h + (north ? -dy : d.edge.includes('s') ? dy : 0));
      setClient({ w, h });
      setPlace({ x: d.place.x + (west ? d.client.w - w : 0), y: d.place.y + (north ? d.client.h - h : 0) });
    };
    const end = (): void => { drag.current = null; };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', end);
    return () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', end); };
  }, []);

  const startDrag = (edge: string | null, e: PointerEvent): void => {
    if (edge === null && (e.target as HTMLElement).closest('span[style*="border"]')) return;
    e.preventDefault();
    drag.current = { edge, x: e.clientX, y: e.clientY, place, client };
  };

  const changeVolume = (value: number): void => {
    const next = Math.max(0, Math.min(1, value));
    volumeNow.current = next;
    setVolume(next);
    playback?.setVolume(next);
    localStorage.setItem(VOLUME_KEY, String(next));
  };
  const toggle = (): void => {
    if (!playback) return;
    if (playback.playing) { playback.pause(); return; }
    if (playback.timeMs >= playback.durationMs) playback.seek(0);
    playback.play();
  };
  const stop = (): void => { playback?.pause(); playback?.seek(0); };
  const skip = (ms: number): void => playback?.seek(Math.max(0, Math.min(playback.timeMs + ms, playback.durationMs)));

  const onKeyDown = (e: KeyboardEvent): void => {
    if (choosing) return;
    const action = ({
      ' ': toggle, ArrowLeft: () => skip(-SKIP_MS), ArrowRight: () => skip(SKIP_MS),
      ArrowUp: () => changeVolume(volume + VOLUME_STEP), ArrowDown: () => changeVolume(volume - VOLUME_STEP),
    } as Record<string, () => void>)[e.key];
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    action();
  };

  const fileManager = useMemo(() => {
    const files = new DefaultFileManager();
    files.currentDrive = 'D';
    files.currentDirs = new Map([['C', 'C:\\'], ['D', 'D:\\'], ['Z', 'Z:\\']]);
    files.onFileRequest = name => getFile(name);
    return files;
  }, []);
  const noFiles = useMemo(() => new Map<string, ArrayBuffer>(), []);
  const choose = async (): Promise<void> => {
    fileManager.virtualFiles = (await listFileMetadata()).map(({ name, size }) => ({ name, size }));
    setChoosing(true);
  };
  const onChosen = useCallback((result: FileDialogResult | null) => {
    setChoosing(false);
    if (result?.data) onOpen({ name: result.path.slice(result.path.lastIndexOf('\\') + 1), data: result.data });
  }, [onOpen]);

  const { time, duration, playing } = state;
  const position = dragged ?? (duration ? time / duration : 0), picture = !!playback?.size;

  return (
    <div
      ref={root} tabIndex={-1}
      style={{ position: 'absolute', left: place.x, top: place.y, zIndex, display: minimized ? 'none' : undefined, font: FONT, outline: 'none' }}
      onPointerDown={onFocus}
      onKeyDown={onKeyDown}
    >
      <Window
        title={file?.name ?? t().mediaPlayer}
        style={WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | (picture ? WS_THICKFRAME : 0)}
        clientW={client.w} clientH={client.h}
        iconElement={MEDIA_ICON_16}
        focused={focused} minimized={minimized}
        onClose={onClose} onMinimize={onMinimize}
        onTitleBarMouseDown={e => startDrag(null, e)}
        onResizeStart={startDrag}
        blocked={choosing}
      >
        <div style={{ width: client.w, height: client.h, background: '#D4D0C8', display: 'flex', flexDirection: 'column' }}>
          {picture && <div ref={screen} style={{ flex: 1, minHeight: 0, background: '#000' }} onClick={toggle} />}
          <div style={{ height: CONTROLS_HEIGHT, flexShrink: 0, boxSizing: 'border-box', padding: '4px 6px 6px' }}>
            <Slider
              label={t().position} width={client.w - 12} value={position} disabled={!duration}
              onChange={setDragged} onRelease={value => { setDragged(null); playback?.seek(value * duration); }}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 3, marginTop: 4 }}>
              <IconButton label={playing ? t().pause : t().play} disabled={!playback} onClick={toggle}>
                {playing ? <path d="M4 3h3v10H4zM9 3h3v10H9z" /> : <path d="M4 2l9 6-9 6z" />}
              </IconButton>
              <IconButton label={t().stop} disabled={!playback} onClick={stop}><path d="M3 3h10v10H3z" /></IconButton>
              <div title={t().open} aria-label={t().open} style={{ width: 26, height: 23, flexShrink: 0 }} onClick={() => void choose()}>
                <Button fontCSS={FONT}><span style={{ display: 'flex', justifyContent: 'center' }}>{FOLDER_ICON_16}</span></Button>
              </div>
              <span role={failed ? 'alert' : undefined} style={{ flex: 1, textAlign: 'center', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', lineHeight: '14px' }}>
                {failed ? t().cannotPlay : playback ? `${clock(position * duration)} / ${clock(duration)}` : ''}
              </span>
              <svg width="14" height="14" viewBox="0 0 16 16" style={{ flexShrink: 0 }}>
                <path d="M1 5h3l4-4v14l-4-4H1z" /><path d="M10 5q2 3 0 6M12 3q4 5 0 10" fill="none" stroke="#000" />
              </svg>
              <Slider label={t().volume} width={84} value={volume} onChange={changeVolume} />
            </div>
          </div>
        </div>
      </Window>
      {choosing && (
        <FileDialog
          mode="open" filter={`${t().mediaPlayer}|${MEDIA_PATTERN}|*.*|*.*`} initialDir="D:\"
          fileManager={fileManager} additionalFiles={noFiles} onResult={onChosen} focused={focused} parentRef={root}
        />
      )}
    </div>
  );
}
