const SAVE_DELAY_MS = 500;

/** Saves a store some time after its last change, or at once when flushed */
export function createDelayedSaver<T>(name: string, save: (data: T) => Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: (() => T) | null = null;

  const flush = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const serialize = pending;
    pending = null;
    if (serialize) save(serialize()).catch(e => console.warn(`Failed to save ${name}:`, e));
  };
  return {
    schedule(serialize: () => T) {
      pending = serialize;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(flush, SAVE_DELAY_MS);
    },
    flush,
  };
}
