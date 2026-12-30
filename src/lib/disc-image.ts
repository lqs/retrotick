/** Reading the files of a CD image (ISO 9660, with the long names of Joliet) */

const SECTOR = 2048;
const FIRST_DESCRIPTOR = 16;
const MAX_DESCRIPTORS = 64;
const DESCRIPTOR_PRIMARY = 1;
const DESCRIPTOR_SUPPLEMENTARY = 2;
const DESCRIPTOR_END = 255;
const ROOT_RECORD = 156; // directory record of the root folder in a volume descriptor
const ESCAPE_SEQUENCES = 88;
const JOLIET_LEVELS = ['%/@', '%/C', '%/E'];
const FLAG_FOLDER = 0x02;
const FLAG_CONTINUED = 0x80; // the next record describes another part of the same file

interface Extent { start: number; size: number }
interface DiscEntry { name: string; folder: boolean; extents: Extent[] }
export interface DiscFile { path: string; data: ArrayBuffer | null } // no data: a folder

const latin1 = (bytes: Uint8Array) => String.fromCharCode(...bytes);

async function read(image: Blob, extent: Extent): Promise<Uint8Array> {
  const start = extent.start * SECTOR;
  return new Uint8Array(await image.slice(start, start + extent.size).arrayBuffer());
}

function parseRecord(bytes: Uint8Array, at: number, joliet: boolean): DiscEntry & { flags: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset + at);
  const id = bytes.subarray(at + 33, at + 33 + bytes[at + 32]);
  let name = joliet ? new TextDecoder('utf-16be').decode(id) : latin1(id);
  if (id.length > 1) name = name.replace(/;\d+$/, '').replace(/\.$/, '');
  const flags = bytes[at + 25];
  return { name, flags, folder: (flags & FLAG_FOLDER) !== 0, extents: [{ start: view.getUint32(2, true), size: view.getUint32(10, true) }] };
}

function parseFolder(bytes: Uint8Array, joliet: boolean): DiscEntry[] {
  const entries: DiscEntry[] = [];
  let continued: DiscEntry | null = null;
  for (let at = 0; at < bytes.length;) {
    const length = bytes[at];
    if (!length) { at = (Math.floor(at / SECTOR) + 1) * SECTOR; continue; } // records do not cross sectors
    const isSelfOrParent = bytes[at + 32] === 1 && bytes[at + 33] <= 1;
    if (!isSelfOrParent) {
      const entry = parseRecord(bytes, at, joliet);
      if (continued) continued.extents.push(...entry.extents); else entries.push(entry);
      continued = entry.flags & FLAG_CONTINUED ? continued ?? entry : null;
    }
    at += length;
  }
  return entries;
}

async function findRoot(image: Blob): Promise<{ root: DiscEntry; joliet: boolean } | null> {
  let primary: DiscEntry | null = null;
  for (let i = 0; i < MAX_DESCRIPTORS; i++) {
    const sector = await read(image, { start: FIRST_DESCRIPTOR + i, size: SECTOR });
    if (sector.length < SECTOR || latin1(sector.subarray(1, 6)) !== 'CD001' || sector[0] === DESCRIPTOR_END) break;
    if (sector[0] === DESCRIPTOR_PRIMARY) primary ??= parseRecord(sector, ROOT_RECORD, false);
    if (sector[0] === DESCRIPTOR_SUPPLEMENTARY && JOLIET_LEVELS.includes(latin1(sector.subarray(ESCAPE_SEQUENCES, ESCAPE_SEQUENCES + 3)))) {
      return { root: parseRecord(sector, ROOT_RECORD, true), joliet: true };
    }
  }
  return primary && { root: primary, joliet: false };
}

/** The files and folders of a CD image one by one, or null when it is not one */
export async function openDiscImage(image: Blob): Promise<AsyncGenerator<DiscFile> | null> {
  const found = await findRoot(image);
  if (!found) return null;
  async function* list(folder: DiscEntry, prefix: string): AsyncGenerator<DiscFile> {
    for (const entry of parseFolder(await read(image, folder.extents[0]), found!.joliet)) {
      if (entry.folder) {
        yield { path: `${prefix}${entry.name}/`, data: null };
        yield* list(entry, `${prefix}${entry.name}/`);
      } else {
        const parts = await Promise.all(entry.extents.map(extent => read(image, extent)));
        const data = parts.length === 1 ? parts[0].buffer as ArrayBuffer : await new Blob(parts as BlobPart[]).arrayBuffer();
        yield { path: prefix + entry.name, data };
      }
    }
  }
  return list(found.root, '');
}
