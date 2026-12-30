/** Settings by section and key, as INI files hold them. Names are compared without regard to case. */
export interface IniSettings {
  sections(): string[];
  entries(section: string): [key: string, value: string][];
  /** The value as it stands in the file */
  get(section: string, key: string): string | undefined;
  /** Without a value the key is removed, and without a key the whole section */
  set(section: string, key: string | null, value: string | null): void;
}

interface Section { name: string; header: string; lines: string[] }

const same = (a: string, b: string) => a.toLowerCase() === b.trim().toLowerCase();

function splitLine(line: string): [string, string] | null {
  const text = line.trim();
  if (!text || text.startsWith(';')) return null;
  const at = text.indexOf('=');
  return at < 0 ? [text, ''] : [text.slice(0, at).trim(), text.slice(at + 1).trim()];
}

/** The text of an INI file. Changes leave comments, blank lines and the order of everything else alone. */
export class IniText implements IniSettings {
  private readonly top: string[] = []; // lines before the first section
  private readonly list: Section[] = [];
  changed = false;

  constructor(text: string) {
    const lines = text.replace(/\x1a[^]*$/, '').split(/\r\n|\n|\r/);
    if (lines[lines.length - 1] === '') lines.pop();
    let current = this.top;
    for (const line of lines) {
      const name = /^\s*\[([^\]]*)/.exec(line)?.[1].trim();
      if (name === undefined) { current.push(line); continue; }
      this.list.push({ name, header: line, lines: current = [] });
    }
  }

  toString(): string {
    return [...this.top, ...this.list.flatMap(section => [section.header, ...section.lines])].map(line => line + '\r\n').join('');
  }

  private find(section: string): Section | undefined { return this.list.find(s => same(s.name, section)); }

  sections(): string[] { return this.list.map(section => section.name); }

  entries(section: string): [string, string][] {
    return (this.find(section)?.lines ?? []).map(splitLine).filter(entry => entry !== null);
  }

  get(section: string, key: string): string | undefined {
    return this.entries(section).find(([name]) => same(name, key))?.[1];
  }

  set(section: string, key: string | null, value: string | null): void {
    let found = this.find(section);
    if (!found && value === null) return;
    this.changed = true;
    if (key === null) { this.list.splice(this.list.indexOf(found!), 1); return; }
    if (!found) this.list.push(found = { name: section, header: `[${section}]`, lines: [] });
    const { lines } = found;
    const at = lines.findIndex(line => same(splitLine(line)?.[0] ?? '', key));
    if (value === null) { if (at >= 0) lines.splice(at, 1); return; }
    const line = `${key}=${value}`;
    if (at >= 0) { lines[at] = line; return; }
    let end = lines.length; // before the blank lines that part the section from the next one
    while (end > 0 && !lines[end - 1].trim()) end--;
    lines.splice(end, 0, line);
  }
}
