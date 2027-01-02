import { useState } from 'preact/hooks';

// What the file dialog consists of: filters, and the pictures and buttons above the list

export function parseFilters(filter: string | undefined): { label: string; pattern: string }[] {
  if (!filter) return [{ label: 'All Files (*.*)', pattern: '*.*' }];
  const parts = filter.split('|');
  const result: { label: string; pattern: string }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    result.push({ label: parts[i], pattern: parts[i + 1] });
  }
  if (result.length === 0) result.push({ label: 'All Files (*.*)', pattern: '*.*' });
  return result;
}

export function matchesFilter(name: string, pattern: string): boolean {
  const pats = pattern.split(';').map(p => p.trim());
  const uName = name.toUpperCase();
  for (const pat of pats) {
    const uPat = pat.toUpperCase();
    if (uPat === '*.*' || uPat === '*') return true;
    const regexStr = uPat.replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.');
    if (new RegExp(`^${regexStr}$`).test(uName)) return true;
  }
  return false;
}

export function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.ceil(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

// --- Icons ---

export function DriveIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" style={{ flexShrink: 0 }}>
      <rect x="2" y="4" width="12" height="8" rx="1" fill="#C0C0C0" stroke="#808080" stroke-width="0.5" />
      <rect x="4" y="6" width="3" height="4" fill="#4040A0" />
      <circle cx="12" cy="8" r="1" fill="#00FF00" />
    </svg>
  );
}

// --- Up button icon ---
export function UpIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16">
      <path d="M3 10h3v3h4v-3h3L8 4z" fill="#808080" />
      <rect x="2" y="13" width="12" height="1" fill="#FFD700" stroke="#996600" stroke-width="0.3" />
    </svg>
  );
}

// --- New Folder icon ---
export function NewFolderIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16">
      <path d="M1 3h5l1-1h5v1H7L6 4H1v8h12V5H7z" fill="#FFD700" stroke="#996600" stroke-width="0.3" />
      <rect x="1" y="4" width="12" height="8" fill="#FFD700" stroke="#996600" stroke-width="0.3" />
      <path d="M10 2v5M7.5 4.5h5" stroke="#FF0000" stroke-width="1.5" />
    </svg>
  );
}

// --- Toolbar button ---
export function ToolbarButton({ onClick, disabled, children }: {
  onClick: () => void; disabled?: boolean; children: any;
}) {
  const [pressed, setPressed] = useState(false);
  return (
    <div
      onPointerDown={() => !disabled && setPressed(true)}
      onPointerUp={() => { setPressed(false); if (!disabled) onClick(); }}
      onPointerLeave={() => setPressed(false)}
      style={{
        width: '24px', height: '22px', display: 'flex', alignItems: 'center',
        justifyContent: 'center', cursor: disabled ? 'default' : 'var(--win2k-cursor)',
        background: '#D4D0C8', opacity: disabled ? 0.5 : 1,
        border: pressed ? '1px solid #808080' : '1px solid transparent',
        boxSizing: 'border-box',
      }}
    >
      {children}
    </div>
  );
}
