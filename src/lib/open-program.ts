import { getFile, listFileMetadata } from './file-store';
import { isExeFile, openWithDefaultApp, type RunExeFn } from './file-utils';

const LIBRARY_TYPES = new Set(['dll', 'ocx', 'drv', 'vxd', 'cpl']);
/** What a screen saver is started with when it is opened */
const SAVER_SHOW = '/s';

const extensionOf = (name: string) => (name.split('.').pop() ?? '').toLowerCase();

interface OpenOptions {
  /** Instead of the usual arguments */
  commandLine?: string;
  /** What to do with a file that no program is there for */
  otherwise?: (data: ArrayBuffer) => void;
}

/** Start a stored program, or open a stored file with the program for it */
export async function openStoredFile(name: string, run: RunExeFn, { commandLine, otherwise }: OpenOptions = {}): Promise<void> {
  const data = await getFile(name);
  if (!data) return;
  const metas = await listFileMetadata(), { ok, peInfo } = isExeFile(data, name);
  if (!ok || !peInfo) {
    if (!await openWithDefaultApp(name, metas, run, getFile)) otherwise?.(data);
    return;
  }
  // Only the libraries next to it are loaded now; the program gets other files when it asks for them
  const folder = name.slice(0, name.lastIndexOf('/') + 1), libraries = new Map<string, ArrayBuffer>();
  const beside = metas.filter(m => m.name !== name && m.name.startsWith(folder) && !m.name.slice(folder.length).includes('/') && LIBRARY_TYPES.has(extensionOf(m.name)));
  await Promise.all(beside.map(async m => {
    const library = await getFile(m.name);
    if (library) libraries.set(m.name, library);
  }));
  run(data, peInfo, libraries.size ? libraries : undefined, name, commandLine ?? (extensionOf(name) === 'scr' ? SAVER_SHOW : undefined));
}
