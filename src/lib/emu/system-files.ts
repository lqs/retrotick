import { readPublicFile } from './public-files';

interface SystemFile { path: string; size: number; asset: string }

/** Files that come with the emulated PC. They are downloaded when a program first asks. */
const SYSTEM_FILES: SystemFile[] = [
  // DPMI host. DJGPP programs look for it next to themselves and then along PATH.
  { path: 'C:\\CWSDPMI.EXE', size: 21325, asset: 'dos/CWSDPMI.EXE' },
];

const contents = new Map<string, Uint8Array>();
/** Files that could not be downloaded count as missing */
const missing = new Set<string>();

export function findSystemFile(path: string): SystemFile | undefined {
  return missing.has(path) ? undefined : SYSTEM_FILES.find(file => file.path === path);
}

/** Contents of a system file, once `fetchSystemFile` has got them */
export function systemFileData(path: string): Uint8Array | null {
  return contents.get(path) ?? null;
}

export async function fetchSystemFile(path: string): Promise<ArrayBuffer | null> {
  const file = findSystemFile(path);
  if (!file) return null;
  try {
    const data = await readPublicFile(file.asset);
    contents.set(path, new Uint8Array(data));
    return data;
  } catch (err) {
    console.warn(`[FS] ${path}:`, err);
    missing.add(path);
    return null;
  }
}
