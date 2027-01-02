import { useState, useEffect, useRef, useCallback, useMemo } from 'preact/hooks';
import { useLayoutEffect } from 'preact/hooks';
import { Window, WS_CAPTION, WS_SYSMENU, WS_THICKFRAME } from './Window';
import { Button } from './Button';
import { ComboBox } from './ComboBox';
import { MessageBox, MB_OK, MB_YESNO, MB_ICONWARNING, IDYES } from './MessageBox';
import type { FileChoice, FileDialogOptions } from '../../lib/emu/common-dialogs';
import { dialogStrings } from '../../lib/dialog-strings';
import type { FileManager, DirEntry } from '../../lib/emu/file-manager';
import { parsePE, extractIcons } from '../../lib/pe';
import { t } from '../../lib/regional-settings';
import { fileIcon16 } from './file-icons';
import { DriveIcon, formatSize, matchesFilter, NewFolderIcon, parseFilters, ToolbarButton, UpIcon } from './file-dialog-parts';

// --- Types ---

export type FileDialogResult = FileChoice;

export interface FileDialogProps extends Omit<FileDialogOptions, 'defaultName'> {
  mode: 'open' | 'save';
  initialFileName?: string;
  fileManager: FileManager;
  additionalFiles: Map<string, ArrayBuffer>;
  onResult: (result: FileDialogResult | null) => void;
  focused?: boolean;
  flashTrigger?: number;
  parentRef?: { current: HTMLDivElement | null };
}

// --- Constants ---
const INVALID_ATTRIBUTES = 0xFFFFFFFF, FILE_ATTRIBUTE_DIRECTORY = 0x10;

const FONT = '11px/1 "Tahoma", "MS Sans Serif", sans-serif';
const DIALOG_W = 420;
const DIALOG_H = 320;
const DRIVES = ['C', 'D', 'Z'];

// --- Main FileDialog component ---

export function FileDialog({
  mode, filter, filterIndex = 0, initialDir, initialFileName, title, extension, multiple, mustExist, createPrompt, overwritePrompt = true, readOnly,
  fileManager, additionalFiles, onResult, focused = true, flashTrigger, parentRef,
}: FileDialogProps) {
  const s = t();
  const defaultTitle = mode === 'open' ? s.open : s.saveAs;
  const dialogTitle = title || defaultTitle;
  const filters = useMemo(() => parseFilters(filter), [filter]);

  // State
  const [currentDir, setCurrentDir] = useState(() => {
    if (initialDir) {
      let d = initialDir.replace(/\//g, '\\').toUpperCase();
      if (!d.endsWith('\\')) d += '\\';
      return d;
    }
    return (fileManager.currentDirs.get(fileManager.currentDrive) || 'D:\\').toUpperCase();
  });
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [iconUrls, setIconUrls] = useState<Map<string, string>>(new Map());
  const iconUrlsRef = useRef<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [asReadOnly, setAsReadOnly] = useState(!!readOnly);
  /** A pattern that was entered as the name */
  const [typedPattern, setTypedPattern] = useState<string | null>(initialFileName && /[*?]/.test(initialFileName) ? initialFileName : null);
  const [problem, setProblem] = useState<{ text: string; create?: string } | null>(null);
  const [fileName, setFileName] = useState(initialFileName || '');
  const [filterIdx, setFilterIdx] = useState(filterIndex < filters.length ? filterIndex : 0);
  const [initialPos, setInitialPos] = useState<{ x: number; y: number } | undefined>();
  const [visible, setVisible] = useState(false);
  const [overwriteConfirm, setOverwriteConfirm] = useState<string | null>(null);
  const [clientSize, setClientSize] = useState({ w: DIALOG_W - 8, h: DIALOG_H });
  const resizeDrag = useRef<{ edge: string; startX: number; startY: number; startW: number; startH: number } | null>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Center dialog on mount
  useLayoutEffect(() => {
    if (!measureRef.current) return;
    const dlgRect = measureRef.current.getBoundingClientRect();
    const parentRect = parentRef?.current?.getBoundingClientRect();
    const cx = parentRect ? parentRect.left + parentRect.width / 2 : window.innerWidth / 2;
    const cy = parentRect ? parentRect.top + parentRect.height / 2 : window.innerHeight / 2;
    const x = Math.max(0, Math.min(cx - dlgRect.width / 2, window.innerWidth - dlgRect.width));
    const y = Math.max(0, Math.min(cy - dlgRect.height / 2, window.innerHeight - dlgRect.height));
    setInitialPos({ x, y });
  }, []);

  useEffect(() => { if (initialPos) setVisible(true); }, [initialPos]);
  useLayoutEffect(() => { if (visible) nameRef.current?.select(); }, [visible]);

  // Resize handling
  const onResizeStart = useCallback((edge: string, e: PointerEvent) => {
    e.preventDefault();
    resizeDrag.current = { edge, startX: e.clientX, startY: e.clientY, startW: clientSize.w, startH: clientSize.h };
  }, [clientSize]);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const d = resizeDrag.current;
      if (!d) return;
      const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
      let w = d.startW, h = d.startH;
      if (d.edge.includes('e')) w = d.startW + dx;
      if (d.edge.includes('w')) w = d.startW - dx;
      if (d.edge.includes('s')) h = d.startH + dy;
      if (d.edge.includes('n')) h = d.startH - dy;
      const minW = 300, minH = 200;
      setClientSize({ w: Math.max(minW, w), h: Math.max(minH, h) });
    };
    const onPointerUp = () => { resizeDrag.current = null; };
    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerUp);
    return () => { document.removeEventListener('pointermove', onPointerMove); document.removeEventListener('pointerup', onPointerUp); };
  }, []);

  // Refresh file list
  const refreshEntries = useCallback(() => {
    const pattern = currentDir + '*.*';
    const raw = fileManager.getVirtualDirListing(pattern, additionalFiles);
    const activePattern = typedPattern ?? (filters[filterIdx]?.pattern || '*.*');
    const filtered = raw.filter(e => {
      if (e.name === '.' || e.name === '..') return false;
      if (e.isDir) return true;
      return matchesFilter(e.name, activePattern);
    });
    filtered.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
    setEntries(filtered);
  }, [currentDir, filterIdx, fileManager, additionalFiles, filters, typedPattern]);

  // Clear selection when directory or filter changes
  useEffect(() => { setSelected([]); }, [currentDir, filterIdx]);

  useEffect(() => {
    refreshEntries();
    // Re-query after a short delay in case virtualFiles is still loading from IndexedDB
    const timer = setTimeout(refreshEntries, 500);
    return () => clearTimeout(timer);
  }, [refreshEntries]);

  // Extract PE icons for exe/com files
  useEffect(() => {
    // Revoke previous URLs
    for (const u of iconUrlsRef.current) URL.revokeObjectURL(u);
    iconUrlsRef.current = [];

    const exeEntries = entries.filter(e => !e.isDir && /\.(exe|com)$/i.test(e.name));
    if (exeEntries.length === 0) { setIconUrls(new Map()); return; }

    let cancelled = false;
    (async () => {
      const map = new Map<string, string>();
      const urls: string[] = [];
      for (const entry of exeEntries) {
        if (cancelled) break;
        const resolved = currentDir + entry.name.toUpperCase();
        const fi = fileManager.findFile(resolved, additionalFiles);
        if (!fi) continue;
        const data = await fileManager.fetchFileData(fi, additionalFiles, resolved);
        if (!data || cancelled) continue;
        try {
          const pe = parsePE(data);
          const icons = extractIcons(pe, data);
          if (icons.length > 0) {
            const url = URL.createObjectURL(icons[0].blob);
            map.set(entry.name, url);
            urls.push(url);
          }
        } catch {}
      }
      if (!cancelled) {
        iconUrlsRef.current = urls;
        setIconUrls(map);
      }
    })();
    return () => { cancelled = true; };
  }, [entries, currentDir, fileManager, additionalFiles]);

  // Navigate into a directory
  const navigateTo = useCallback((dir: string) => {
    let d = dir.toUpperCase();
    if (!d.endsWith('\\')) d += '\\';
    setCurrentDir(d);
    setFileName('');
  }, []);

  // Go up one level
  const goUp = useCallback(() => {
    if (currentDir.length <= 3) return; // already at root
    const trimmed = currentDir.endsWith('\\') ? currentDir.slice(0, -1) : currentDir;
    const lastSlash = trimmed.lastIndexOf('\\');
    if (lastSlash >= 2) navigateTo(trimmed.substring(0, lastSlash + 1));
  }, [currentDir, navigateTo]);

  const choose = (choice: FileChoice) => onResult({ ...choice, filterIndex: filterIdx, readOnly: asReadOnly });

  /** A name without an extension gets that of the filter, or the one the program gives */
  const withExtension = (path: string): string => {
    if (extension === undefined || /\.[^\\.]*$/.test(path)) return path;
    const fromFilter = /^\*\.([^*?.;]+)/.exec(filters[filterIdx]?.pattern ?? '')?.[1];
    return extension || fromFilter ? `${path}.${fromFilter ?? extension}` : path;
  };

  const isFolderAt = (path: string): boolean => {
    const attributes = fileManager.getFileAttributes(path.replace(/\\$/, ''), additionalFiles);
    return attributes !== INVALID_ATTRIBUTES && !!(attributes & FILE_ATTRIBUTE_DIRECTORY);
  };
  const fileAt = (path: string) => fileManager.findFile(path, additionalFiles);

  /** Take the files with their contents, which the program is going to read */
  const open = async (paths: string[]) => {
    const found = await Promise.all(paths.map(async path => {
      const file = fileAt(path), data = file && await fileManager.fetchFileData(file, additionalFiles, path);
      return { path, data: data ?? undefined };
    }));
    choose({ ...found[0], others: found.slice(1) });
  };

  const confirmOpen = (paths: string[]) => {
    const names = paths.map(path => (fileAt(path) ? path : withExtension(path))), nameOf = (path: string) => path.slice(path.lastIndexOf('\\') + 1);
    if (mode === 'save') {
      if (overwritePrompt && fileAt(names[0])) setOverwriteConfirm(names[0]);
      else choose({ path: names[0] });
      return;
    }
    const missing = names.find(path => !fileAt(path));
    if (missing && mustExist) setProblem({ text: dialogStrings().fileNotFound.replace('{0}', nameOf(missing)) });
    else if (missing && createPrompt) setProblem({ text: dialogStrings().createFile.replace('{0}', nameOf(missing)), create: missing });
    else void open(names);
  };

  const onDoubleClick = (entry: DirEntry) => {
    if (entry.isDir) navigateTo(currentDir + entry.name);
    else confirmOpen([currentDir + entry.name]);
  };

  // Single-click entry
  const onClickEntry = (entry: DirEntry, e: MouseEvent) => {
    let names = [entry.name];
    if (multiple && !entry.isDir) {
      if (e.ctrlKey || e.metaKey) names = selected.includes(entry.name) ? selected.filter(name => name !== entry.name) : [...selected, entry.name];
      else if (e.shiftKey && selected.length) {
        const [a, b] = [selected[0], entry.name].map(name => entries.findIndex(other => other.name === name)).sort((x, y) => x - y);
        names = entries.slice(a, b + 1).filter(other => !other.isDir).map(other => other.name);
        names.sort((x, y) => Number(y === selected[0]) - Number(x === selected[0]));
      }
    }
    setSelected(names);
    if (!entry.isDir) setFileName(names.length > 1 ? names.map(name => `"${name}"`).join(' ') : names[0] ?? '');
  };

  // Confirm selection (Open/Save button)
  const onConfirm = () => {
    const name = fileName.trim();
    const quoted = multiple ? [...name.matchAll(/"([^"]+)"/g)].map(match => match[1]) : [];
    if (quoted.length) { confirmOpen(quoted.map(part => (/^[A-Za-z]:\\/.test(part) ? part : currentDir + part))); return; }
    const only = name.replace(/"/g, '').replace(/\//g, '\\');
    if (!only) return;
    const path = /^[A-Za-z]:/.test(only) ? only : only.startsWith('\\') ? currentDir.slice(0, 2) + only : currentDir + only;
    if (/[*?]/.test(path)) {
      const at = path.lastIndexOf('\\') + 1;
      if (at !== currentDir.length) setCurrentDir(path.slice(0, at).toUpperCase());
      setTypedPattern(path.slice(at));
      return;
    }
    if (only === '..') { goUp(); return; }
    const entry = entries.find(e => e.name.toUpperCase() === only.toUpperCase());
    const isFolder = entry?.isDir || (!entry && !fileAt(path) && (/^[A-Za-z]:\\?$/.test(path) || isFolderAt(path)));
    if (isFolder) navigateTo(path);
    else confirmOpen([entry ? currentDir + entry.name : path]);
  };

  // Import from PC
  const onImportFromPC = useCallback(() => {
    const input = document.createElement('input');
    input.type = 'file';
    // Apply filter
    const activePattern = filters[filterIdx]?.pattern || '*.*';
    if (activePattern !== '*.*' && activePattern !== '*') {
      const exts: string[] = [];
      activePattern.split(';').forEach(p => {
        const m = p.trim().match(/\*(\.\w+)/);
        if (m) exts.push(m[1]);
      });
      if (exts.length > 0) input.accept = exts.join(',');
    }
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      file.arrayBuffer().then(data => {
        const zPath = 'Z:\\' + file.name.toUpperCase();
        choose({ path: zPath, data });
      });
    };
    input.addEventListener('cancel', () => { /* do nothing, dialog stays open */ });
    input.click();
  }, [filterIdx, filters, onResult, asReadOnly]);

  // Create new folder
  const onNewFolder = useCallback(() => {
    const name = prompt(s.newFolderPrompt);
    if (!name) return;
    const path = currentDir + name.toUpperCase();
    fileManager.createDirectory(path);
    // Refresh
    setCurrentDir(prev => prev); // force re-render
    // Actually need to change to trigger useEffect
    setFilterIdx(prev => { setFilterIdx(prev); return prev; });
    navigateTo(currentDir); // triggers refresh
  }, [currentDir, fileManager, navigateTo]);

  // Handle Enter key on filename input
  const onFileNameKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); onConfirm(); }
  };

  const onListKeyDown = (e: KeyboardEvent) => {
    const at = entries.findIndex(entry => entry.name === selected[selected.length - 1]), entry = entries[at];
    if (e.key === 'Enter') { e.preventDefault(); if (entry?.isDir) onDoubleClick(entry); else onConfirm(); return; }
    if (e.key === 'Backspace') { e.preventDefault(); if (canGoUp) goUp(); return; }
    const to = { ArrowUp: Math.max(0, at - 1), ArrowDown: Math.min(entries.length - 1, at + 1), Home: 0, End: entries.length - 1 }[e.key];
    if (to === undefined || !entries[to]) return;
    e.preventDefault();
    onClickEntry(entries[to], { ctrlKey: false, metaKey: false, shiftKey: false } as MouseEvent);
    (e.currentTarget as HTMLElement).children[to]?.scrollIntoView({ block: 'nearest' });
  };

  // Current drive letter
  const currentDriveLetter = currentDir.length >= 2 ? currentDir[0] : 'D';
  const canGoUp = currentDir.length > 3;

  // Drive display name
  const driveLabel = (d: string) => {
    if (d === 'C') return '(C:) System';
    if (d === 'D') return '(D:) Desktop';
    if (d === 'Z') return '(Z:) Imported';
    return `(${d}:)`;
  };

  return (
    <div ref={measureRef} tabIndex={-1} onKeyUp={e => e.stopPropagation()} onKeyDown={e => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); onResult(null); }
    }} style={{
      outline: 'none',
      visibility: visible ? 'visible' : 'hidden', position: 'absolute',
      font: FONT, zIndex: 300,
    }}>
      <Window title={dialogTitle} style={WS_CAPTION | WS_SYSMENU | WS_THICKFRAME}
        clientW={clientSize.w} clientH={clientSize.h}
        focused={focused} draggable initialPos={initialPos} flashTrigger={flashTrigger}
        onClose={() => onResult(null)} onResizeStart={onResizeStart}>
        <div style={{ padding: '8px', display: 'flex', flexDirection: 'column', gap: '4px',
          width: '100%', height: '100%', boxSizing: 'border-box' }}>

          {/* --- Top toolbar: Look in + navigation --- */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ whiteSpace: 'nowrap', font: FONT }}>{mode === 'open' ? s.lookIn : s.saveIn}</span>
            {/* Drive/path combo */}
            <div style={{ flex: 1, height: '22px' }}>
              <ComboBox
                items={DRIVES.map(d => driveLabel(d))}
                selectedIndex={DRIVES.indexOf(currentDriveLetter)}
                onSelect={(i) => navigateTo(DRIVES[i] + ':\\')}
                font={FONT}
                renderSelected={() => (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <DriveIcon />{' '}{currentDir.slice(0, -1) || currentDriveLetter + ':'}
                  </span>
                )}
                renderItem={(i, text) => (
                  <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <DriveIcon /> {text}
                  </span>
                )}
              />
            </div>
            {/* Toolbar buttons */}
            <ToolbarButton onClick={goUp} disabled={!canGoUp}><UpIcon /></ToolbarButton>
            <ToolbarButton onClick={onNewFolder}><NewFolderIcon /></ToolbarButton>
          </div>

          {/* --- File list area --- */}
          <div tabIndex={0} onKeyDown={e => onListKeyDown(e as unknown as KeyboardEvent)} style={{
            flex: 1, background: '#FFF', boxSizing: 'border-box', outline: 'none',
            border: '1px solid', borderColor: '#808080 #FFF #FFF #808080',
            boxShadow: 'inset 1px 1px 0 #404040, inset -1px -1px 0 #D4D0C8',
            overflowY: 'auto', overflowX: 'hidden',
          }}>
            {entries.length === 0 && (
              <div style={{ padding: '8px', color: '#808080', font: FONT }}>
                {s.empty}
              </div>
            )}
            {entries.map(entry => {
              const isSelected = selected.includes(entry.name);
              return (
                <div key={entry.name}
                  onClick={(e) => { e.stopPropagation(); onClickEntry(entry, e as unknown as MouseEvent); }}
                  onDblClick={() => onDoubleClick(entry)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: '4px',
                    padding: '1px 4px', cursor: 'var(--win2k-cursor)',
                    background: isSelected ? '#0A246A' : 'transparent',
                    color: isSelected ? '#FFF' : '#000',
                    font: FONT, whiteSpace: 'nowrap',
                  }}
                >
                  {fileIcon16(entry.name, { isFolder: entry.isDir, iconUrl: iconUrls.get(entry.name) })}
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {entry.name}
                  </span>
                  {!entry.isDir && (
                    <span style={{ color: isSelected ? '#CCC' : '#808080', fontSize: '10px', marginLeft: '8px' }}>
                      {formatSize(entry.size)}
                    </span>
                  )}
                </div>
              );
            })}
          </div>

          {/* --- File name row --- */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ whiteSpace: 'nowrap', font: FONT, width: '76px' }}>{s.fileName}</span>
            <input
              ref={nameRef}
              type="text"
              value={fileName}
              onInput={(e) => setFileName((e.target as HTMLInputElement).value)}
              onKeyDown={onFileNameKeyDown}
              style={{
                flex: 1, height: '22px', boxSizing: 'border-box',
                background: '#FFF',
                border: '1px solid', borderColor: '#808080 #FFF #FFF #808080',
                boxShadow: 'inset 1px 1px 0 #404040',
                font: FONT, padding: '2px 4px', outline: 'none',
              }}
            />
            <div style={{ width: '75px', height: '23px', cursor: 'var(--win2k-cursor)' }}
              onClick={onConfirm}>
              <Button fontCSS={FONT} isDefault>{mode === 'open' ? s.open : s.save}</Button>
            </div>
          </div>

          {/* --- Filter row --- */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <span style={{ whiteSpace: 'nowrap', font: FONT, width: '76px' }}>{s.filesOfType}</span>
            {/* Filter combo */}
            <div style={{ flex: 1, minWidth: 0, height: '22px' }}>
              <ComboBox
                items={filters.map(f => f.label)}
                selectedIndex={filterIdx}
                onSelect={(i) => { setFilterIdx(i); setTypedPattern(null); }}
                font={FONT}
              />
            </div>
            <div style={{ width: '75px', height: '23px', cursor: 'var(--win2k-cursor)' }}
              onClick={() => onResult(null)}>
              <Button fontCSS={FONT}>{s.cancel}</Button>
            </div>
          </div>

          {/* --- Import from PC button --- */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: '12px', marginTop: '2px' }}>
            {mode === 'open' && (
              <div style={{ height: '23px', cursor: 'var(--win2k-cursor)', paddingLeft: '76px' }}
                onClick={onImportFromPC}>
                <div style={{ width: 'auto', height: '100%', display: 'inline-block' }}>
                  <button
                    style={{
                      height: '100%', background: '#D4D0C8', cursor: 'var(--win2k-cursor)',
                      border: '1px solid', borderColor: '#FFF #404040 #404040 #FFF',
                      boxShadow: 'inset 1px 1px 0 #D4D0C8, inset -1px -1px 0 #808080',
                      font: FONT, padding: '0 8px', whiteSpace: 'nowrap',
                    }}
                  >
                    {s.importFromPC}
                  </button>
                </div>
              </div>
            )}
            {readOnly !== undefined && (
              <label style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <input type="checkbox" checked={asReadOnly} style={{ margin: 0 }} onChange={e => setAsReadOnly((e.target as HTMLInputElement).checked)} />{dialogStrings().readOnly}
              </label>
            )}
          </div>
        </div>
      </Window>
      {problem && (
        <MessageBox
          caption={dialogTitle} text={problem.text} type={(problem.create ? MB_YESNO : MB_OK) | MB_ICONWARNING} focused
          onDismiss={(id) => {
            if (id === IDYES && problem.create) void open([problem.create]);
            setProblem(null);
          }}
        />
      )}
      {overwriteConfirm && (
        <MessageBox
          caption={dialogTitle}
          text={s.confirmOverwrite.replace('{0}', overwriteConfirm.substring(overwriteConfirm.lastIndexOf('\\') + 1))}
          type={MB_YESNO | MB_ICONWARNING}
          focused
          onDismiss={(id) => {
            if (id === IDYES) choose({ path: overwriteConfirm });
            setOverwriteConfirm(null);
          }}
        />
      )}
    </div>
  );
}
