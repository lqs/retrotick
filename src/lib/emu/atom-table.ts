// Win16 atom table — used for both the per-task and the global table

const FIRST_STRING_ATOM = 0xC000;

export class AtomTable {
  private atoms = new Map<number, { name: string; refs: number }>();
  private next = FIRST_STRING_ATOM;

  /** "#123" names an integer atom, which needs no table entry */
  private static integerAtom(name: string): number {
    const m = /^#(\d+)$/.exec(name);
    const value = m ? parseInt(m[1], 10) : 0;
    return value < FIRST_STRING_ATOM ? value : 0;
  }

  find(name: string): number {
    const integer = AtomTable.integerAtom(name);
    if (integer) return integer;
    const key = name.toUpperCase();
    for (const [atom, entry] of this.atoms) {
      if (entry.name.toUpperCase() === key) return atom;
    }
    return 0;
  }

  add(name: string): number {
    if (!name) return 0;
    const existing = this.find(name);
    if (existing) {
      const entry = this.atoms.get(existing);
      if (entry) entry.refs++;
      return existing;
    }
    if (this.next > 0xFFFF) return 0;
    const atom = this.next++;
    this.atoms.set(atom, { name, refs: 1 });
    return atom;
  }

  /** Drops one reference; returns 0 on success, the atom itself if it is unknown */
  delete(atom: number): number {
    if (atom < FIRST_STRING_ATOM) return 0;
    const entry = this.atoms.get(atom);
    if (!entry) return atom;
    if (--entry.refs === 0) this.atoms.delete(atom);
    return 0;
  }

  name(atom: number): string {
    if (atom && atom < FIRST_STRING_ATOM) return `#${atom}`;
    return this.atoms.get(atom)?.name ?? '';
  }
}
