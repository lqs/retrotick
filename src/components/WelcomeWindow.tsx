import { useState, useRef, useEffect } from 'preact/hooks';
import { Window, WS_CAPTION, WS_SYSMENU, WS_MINIMIZEBOX } from './win2k/Window';
import { Button } from './win2k/Button';
import { Progress } from './win2k/Progress';
import { EXE_ICON_32 } from './win2k/file-icons';
import { listFileMetadata } from '../lib/file-store';
import { EXAMPLE_GROUPS, EXAMPLE_PROGRAMS, fetchProgram, iconOf, storedProgram, type ExampleGroup, type ExampleProgram } from '../lib/example-programs';
import { openStoredFile } from '../lib/open-program';
import type { RunExeFn } from '../lib/file-utils';
import { t } from '../lib/regional-settings';

const FONT = '11px "Tahoma", sans-serif';
const FONT_SMALL = '10px "Tahoma", sans-serif';
const WIDTH = 450, USUAL_HEIGHT = 410, ROW_HEIGHT = 20, ICON_SIZE = 16;

/** How far a download is, from 0 to 1, or that it failed */
type Download = number | 'failed';

interface WelcomeWindowProps {
  onRunExe: RunExeFn;
  onOpenFolder: (path: string) => void;
  onClose: () => void;
  onFocus: () => void;
  onMinimize: () => void;
  zIndex: number;
  focused: boolean;
  minimized: boolean;
}

function ProgramIcon({ program }: { program: ExampleProgram }) {
  const [missing, setMissing] = useState(false);
  if (missing) return <span style={{ width: '32px', height: '32px', zoom: ICON_SIZE / 32 }}>{EXE_ICON_32}</span>;
  // The host refuses pictures to other sites, and a local copy or a preview counts as one
  return <img src={iconOf(program)} crossOrigin="anonymous" referrerPolicy="no-referrer" alt="" width={ICON_SIZE} height={ICON_SIZE} draggable={false} onError={() => setMissing(true)} />;
}

interface ProgramRowProps {
  program: ExampleProgram;
  stored: boolean;
  chosen: boolean;
  download?: Download;
  onChoose: (chosen: boolean) => void;
  onOpen: () => void;
}

function ProgramRow({ program, stored, chosen, download, onChoose, onOpen }: ProgramRowProps) {
  const loading = typeof download === 'number';
  return (
    <label title={program.notice} style={{ height: `${ROW_HEIGHT}px`, display: 'flex', alignItems: 'center', gap: '4px', font: FONT, whiteSpace: 'nowrap', cursor: 'var(--win2k-cursor)' }}>
      <input
        type="checkbox" checked={stored || chosen} disabled={stored || loading} style={{ margin: 0, flexShrink: 0 }}
        onChange={(e: Event) => onChoose((e.currentTarget as HTMLInputElement).checked)}
      />
      <ProgramIcon program={program} />
      {stored
        ? <button type="button" onClick={onOpen} style={{ font: FONT, padding: 0, border: 0, background: 'none', color: '#0000FF', textDecoration: 'underline', cursor: 'pointer' }}>{program.title}</button>
        : <span>{program.title}</span>}
      {loading && <span style={{ width: '50px', height: '12px', flexShrink: 0 }}><Progress percent={download * 100} /></span>}
      {download === 'failed' && <span style={{ color: '#C00000' }}>{t().failed}</span>}
      {download === undefined && !stored && !!program.megabytes && <span style={{ color: '#808080' }}>{program.megabytes} {t().sizeMB}</span>}
    </label>
  );
}

const Line = () => <div style={{ borderTop: '1px solid #808080', borderBottom: '1px solid #FFF', margin: '6px 0' }} />;

export function WelcomeWindow({ onRunExe, onOpenFolder, onClose, onFocus, onMinimize, zIndex, focused, minimized }: WelcomeWindowProps) {
  const [names, setNames] = useState<string[]>([]);
  const [downloads, setDownloads] = useState<Map<string, Download>>(new Map());
  // The small ones are there in a moment, so they are chosen from the start
  const [chosen, setChosen] = useState(() => new Set(EXAMPLE_PROGRAMS.filter(program => !program.megabytes).map(program => program.id)));
  const [installing, setInstalling] = useState(false);
  const initialPos = useRef({ x: Math.max(0, (window.innerWidth - WIDTH) / 2), y: Math.max(0, (window.innerHeight - USUAL_HEIGHT) / 2) });

  useEffect(() => {
    const refresh = () => { listFileMetadata().then(metas => setNames(metas.map(meta => meta.name))); };
    refresh();
    window.addEventListener('desktop-files-changed', refresh);
    return () => window.removeEventListener('desktop-files-changed', refresh);
  }, []);

  const isStored = (program: ExampleProgram) => !!storedProgram(program, names);
  const waiting = EXAMPLE_PROGRAMS.filter(program => chosen.has(program.id) && !isStored(program));

  const choose = (id: string, on: boolean) => setChosen(prev => {
    const next = new Set(prev);
    if (on) next.add(id); else next.delete(id);
    return next;
  });

  const showDownload = (id: string, state?: Download) => setDownloads(prev => {
    const next = new Map(prev);
    if (state === undefined) next.delete(id); else next.set(id, state);
    return next;
  });

  const openProgram = async (program: ExampleProgram) => {
    const stored = storedProgram(program, (await listFileMetadata()).map(meta => meta.name));
    if (stored?.endsWith('/')) onOpenFolder(stored);
    else if (stored) await openStoredFile(stored, onRunExe, { commandLine: program.commandLine });
  };

  const install = async () => {
    setInstalling(true);
    // Small downloads first, so that there is something to play with while the others arrive
    for (const program of [...waiting].sort((a, b) => (a.megabytes ?? 0) - (b.megabytes ?? 0))) {
      try {
        showDownload(program.id, 0);
        await fetchProgram(program, part => showDownload(program.id, part));
        showDownload(program.id);
      } catch (err) {
        console.error(`[Welcome] ${program.id}:`, err);
        showDownload(program.id, 'failed');
      }
    }
    setInstalling(false);
  };

  const renderGroup = ({ labelKey, items }: ExampleGroup) => (
    <div key={labelKey} style={{ marginBottom: '8px' }}>
      <div style={{ font: FONT, fontWeight: 'bold', marginBottom: '2px' }}>{t()[labelKey]}</div>
      {items.map(program => (
        <ProgramRow
          key={program.id} program={program} stored={isStored(program)} chosen={chosen.has(program.id)} download={downloads.get(program.id)}
          onChoose={on => choose(program.id, on)} onOpen={() => openProgram(program)}
        />
      ))}
    </div>
  );
  const [games, ...others] = EXAMPLE_GROUPS;

  return (
    <div style={{ position: 'absolute', inset: 0, zIndex, display: minimized ? 'none' : undefined, pointerEvents: 'none' }} onPointerDown={onFocus}>
      <div style={{ pointerEvents: 'auto', display: 'inline-block' }}>
        <Window
          title={t().welcomeTitle}
          style={WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX}
          clientW={WIDTH}
          focused={focused}
          minimized={minimized}
          onClose={onClose}
          onMinimize={onMinimize}
          draggable
          initialPos={initialPos.current}
        >
          <div style={{ background: '#D4D0C8', padding: '10px 12px' }}>
            <div style={{ fontSize: '16px', fontFamily: 'Tahoma, sans-serif', fontWeight: 'bold', lineHeight: '1.4', color: '#000', textShadow: '1px 1px 0 #FFF, -1px -1px 0 #808080' }}>
              {t().welcomeHeading}
            </div>
            <div style={{ font: FONT, lineHeight: '1.4', marginTop: '4px' }}>{t().welcomeIntro}</div>
            <Line />
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', marginBottom: '-8px' }}>
              <div>{renderGroup(games)}</div>
              <div style={{ minWidth: '130px' }}>{others.map(renderGroup)}</div>
            </div>
            <Line />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ font: FONT_SMALL, color: '#808080', lineHeight: '1.3', flex: 1, marginRight: '12px' }}>
                {t().welcomeDisclaimer}
              </div>
              <div style={{ width: '90px', height: '23px', flexShrink: 0 }} onClick={installing || !waiting.length ? undefined : install}>
                <Button fontCSS={FONT} isDefault disabled={installing || !waiting.length}>{t().install}</Button>
              </div>
            </div>
          </div>
        </Window>
      </div>
    </div>
  );
}
