interface Entry { type: string; data: unknown }

export class HandleTable {
  private handles = new Map<number, Entry>();
  /** The same handles by type */
  private byType = new Map<string, Map<number, unknown>>();
  private first = 0x1000;
  private nextHandle = this.first;
  private limit = Infinity;

  /** Give handles from here on */
  startAt(handle: number): void { this.first = this.nextHandle = handle; }

  /** Give only handles below a limit, and those that became free again */
  limitTo(limit: number): void { this.limit = limit; }

  private nextFree(): number {
    if (this.nextHandle >= this.limit) this.nextHandle = this.first;
    const start = this.nextHandle;
    while (this.handles.has(this.nextHandle)) {
      if (++this.nextHandle >= this.limit) this.nextHandle = this.first;
      if (this.nextHandle === start) throw new Error('out of handles');
    }
    return this.nextHandle++;
  }

  alloc(type: string, data: unknown): number {
    const h = this.nextFree();
    this.set(h, type, data);
    return h;
  }

  /** Store with a specific handle value (for DOS handles etc.) */
  set(handle: number, type: string, data: unknown): void {
    this.free(handle);
    this.handles.set(handle, { type, data });
    let same = this.byType.get(type);
    if (!same) this.byType.set(type, same = new Map());
    same.set(handle, data);
  }

  get<T>(handle: number): T | null {
    const entry = this.handles.get(handle);
    return entry ? entry.data as T : null;
  }

  getType(handle: number): string | null {
    const entry = this.handles.get(handle);
    return entry ? entry.type : null;
  }

  size(): number { return this.handles.size; }

  free(handle: number): void {
    const entry = this.handles.get(handle);
    if (!entry) return;
    this.handles.delete(handle);
    this.byType.get(entry.type)!.delete(handle);
  }

  findByType<T = unknown>(type: string): [number, T][] {
    return [...this.byType.get(type) ?? []] as [number, T][];
  }
}
