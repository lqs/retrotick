const BLOCK = 512;
const NAME = [0, 100], SIZE = [124, 12], TYPE = 156, PREFIX = [345, 155];
const REGULAR_FILE = '0'.charCodeAt(0), DIRECTORY = '5'.charCodeAt(0);

export interface TarEntry { path: string; data: Uint8Array<ArrayBuffer>; isFolder: boolean }

/** Files and folders of a tar archive (ustar) */
export function readTar(archive: Uint8Array<ArrayBuffer>): TarEntry[] {
  const decoder = new TextDecoder(), entries: TarEntry[] = [];
  const text = (at: number, [offset, length]: number[]) => decoder.decode(archive.subarray(at + offset, at + offset + length)).replace(/\0.*$/s, '');
  for (let at = 0; at + BLOCK <= archive.length && archive[at];) {
    const size = parseInt(text(at, SIZE), 8) || 0, type = archive[at + TYPE], prefix = text(at, PREFIX), start = at + BLOCK;
    if (start + size > archive.length) throw new Error('The archive is cut off');
    if (type === REGULAR_FILE || type === DIRECTORY) {
      entries.push({ path: (prefix && prefix + '/') + text(at, NAME), data: archive.subarray(start, start + size), isFolder: type === DIRECTORY });
    }
    at = start + Math.ceil(size / BLOCK) * BLOCK;
  }
  return entries;
}
