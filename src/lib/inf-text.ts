/** A line of an INF file, "key = field, field" or only fields */
export interface InfLine { key: string | null; fields: string[] }
export interface InfSection { name: string; lines: InfLine[] }

/** Fields of a line up to a comment. Quotes keep commas, blanks and semicolons; two in a row stand for one. */
function splitFields(text: string): { key: string | null; fields: string[] } {
  const fields: string[] = [];
  let key: string | null = null, field = '', quoted = false, kept = 0;
  const end = () => {
    // Blanks around a field go, but not those inside quotes
    fields.push(field.slice(0, kept) + field.slice(kept).trimEnd());
    field = ''; kept = 0;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted;
      kept = field.length;
    } else if (quoted) field += c;
    else if (c === ';') break;
    else if (c === ',') end();
    else if (c === '=' && key === null && !fields.length) { end(); key = fields.pop()!; }
    else if (field || !/\s/.test(c)) field += c;
  }
  if (field || fields.length || key !== null || kept) end();
  return { key, fields };
}

/** The text of an INF file, which says how to install something. Names are compared without regard to case. */
export class InfText {
  readonly sections: InfSection[] = [];

  constructor(text: string) { this.append(text); }

  /** Add another file; sections with the same name become one */
  append(text: string): void {
    let current: InfSection | undefined;
    const lines = text.replace(/\x1a[^]*$/, '').split(/\r\n|\n|\r/);
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i].trim();
      while (/\\$/.test(line) && !/^\s*;/.test(line) && i + 1 < lines.length) line = line.slice(0, -1) + lines[++i].trim();
      const name = /^\[([^\]]*)/.exec(line)?.[1].trim();
      if (name !== undefined) {
        current = this.section(name);
        if (!current) this.sections.push(current = { name, lines: [] });
        continue;
      }
      const { key, fields } = splitFields(line);
      if (current && (key !== null || fields.length)) current.lines.push({ key, fields });
    }
  }

  section(name: string): InfSection | undefined {
    const lower = name.toLowerCase();
    return this.sections.find(section => section.name.toLowerCase() === lower);
  }

  /** The key of a line; one with a single field is found by that field */
  static keyOf(line: InfLine): string | null { return line.key ?? (line.fields.length === 1 ? line.fields[0] : null); }

  find(section: string, key: string): InfLine | undefined {
    const lower = key.toLowerCase();
    return this.section(section)?.lines.find(line => this.expand(InfText.keyOf(line) ?? '').toLowerCase() === lower);
  }

  /** Put in what stands between percent signs: a text of [Strings], or the folder with this number */
  expand(text: string, folder: (id: number) => string | undefined = () => undefined): string {
    if (!text.includes('%')) return text;
    return text.replace(/%([^%]*)%/g, (whole, name: string) => {
      if (!name) return '%';
      const lower = name.toLowerCase();
      const value = this.section('Strings')?.lines.find(line => line.key?.toLowerCase() === lower)?.fields.join(',');
      return value ?? (/^-?\d+$/.test(name) ? folder(+name) : undefined) ?? whole;
    });
  }
}
