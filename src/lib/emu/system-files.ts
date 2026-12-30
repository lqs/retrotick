import { gunzipSync } from 'fflate';
import { readPublicFile } from './public-files';
import { emptyTypeLibrary } from './win32/automation/type-library-file';
import { STANDARD_LIBRARIES } from './win32/automation/constants';
import { parseGuid } from './win32/ole/com-helpers';

interface SystemFile { path: string; size: number; asset?: string; data?: Uint8Array }

const made = (path: string, data: Uint8Array): SystemFile => ({ path, size: data.length, data });

/** Files that come with the emulated PC. They are downloaded when a program first asks,
 *  compressed with gzip: some security software blocks downloads of programs. */
const SYSTEM_FILES: SystemFile[] = [
  // DPMI host. DJGPP programs look for it next to themselves and then along PATH.
  { path: 'C:\\CWSDPMI.EXE', size: 21325, asset: 'dos/cwsdpmi.bin' },
  // Type libraries that others refer to
  ...STANDARD_LIBRARIES.map(({ path, guid, major }) => made(path, emptyTypeLibrary(parseGuid(guid)!, 'stdole', 'OLE Automation', major))),
];

const contents = new Map<string, Uint8Array>();
/** Files that could not be downloaded count as missing */
const missing = new Set<string>();

export function findSystemFile(path: string): SystemFile | undefined {
  return missing.has(path) ? undefined : SYSTEM_FILES.find(file => file.path === path);
}

/** Contents of a system file, once `fetchSystemFile` has got them */
export function systemFileData(path: string): Uint8Array | null {
  return findSystemFile(path)?.data ?? contents.get(path) ?? null;
}

export async function fetchSystemFile(path: string): Promise<ArrayBuffer | null> {
  const file = findSystemFile(path);
  if (file?.data) return file.data.slice().buffer;
  if (!file?.asset) return null;
  try {
    const data = gunzipSync(new Uint8Array(await readPublicFile(file.asset)));
    contents.set(path, data);
    return data.slice().buffer;
  } catch (err) {
    console.warn(`[FS] ${path}:`, err);
    missing.add(path);
    return null;
  }
}
