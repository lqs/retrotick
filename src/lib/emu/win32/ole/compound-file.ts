/** Compound files: storages and streams inside one file, as OLE documents have them (MS-CFB, version 3) */

export interface StreamNode { kind: 'stream'; name: string; data: Uint8Array; size: number }
export interface StorageNode {
  kind: 'storage'; name: string; children: Map<string, StorageNode | StreamNode>;
  clsid: Uint8Array; stateBits: number; created: bigint; modified: bigint;
}

const SIGNATURE = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const HEADER_SIZE = 512, SECTOR = 512, MINI_SECTOR = 64, MINI_CUTOFF = 4096, ENTRY_SIZE = 128;
const FREE_SECTOR = 0xFFFFFFFF, END_OF_CHAIN = 0xFFFFFFFE, FAT_SECTOR = 0xFFFFFFFD, DIFAT_SECTOR = 0xFFFFFFFC;
const NO_ENTRY = 0xFFFFFFFF, HEADER_DIFAT = 109, IDS_PER_SECTOR = SECTOR / 4, MAX_NAME = 31;
const TYPE_STORAGE = 1, TYPE_STREAM = 2, TYPE_ROOT = 5, RED = 0, BLACK = 1;

export function newStorage(name: string): StorageNode {
  return { kind: 'storage', name, children: new Map(), clsid: new Uint8Array(16), stateBits: 0, created: 0n, modified: 0n };
}

export const newStream = (name: string): StreamNode => ({ kind: 'stream', name, data: new Uint8Array(0), size: 0 });

/** Names are the same whatever their capitals */
export const nameKey = (name: string): string => name.toUpperCase();

export const streamContents = (node: StreamNode): Uint8Array => node.data.subarray(0, node.size);

export function resizeStream(node: StreamNode, size: number): void {
  if (size > node.data.length) {
    const data = new Uint8Array(Math.max(size, node.data.length * 2));
    data.set(streamContents(node));
    node.data = data;
  } else if (size < node.size) node.data.fill(0, size, node.size);
  node.size = size;
}

export function copyNode<T extends StorageNode | StreamNode>(node: T): T {
  if (node.kind === 'stream') return { ...node, data: streamContents(node).slice() };
  return { ...node, clsid: node.clsid.slice(), children: new Map([...node.children].map(([key, child]) => [key, copyNode(child)])) };
}

export function isCompoundFile(file: Uint8Array): boolean {
  return file.length >= HEADER_SIZE && SIGNATURE.every((byte, i) => file[i] === byte);
}

export function readCompoundFile(file: Uint8Array): StorageNode | null {
  if (!isCompoundFile(file)) return null;
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const sectorSize = 1 << view.getUint16(30, true), miniSize = 1 << view.getUint16(32, true);
  const cutoff = view.getUint32(56, true), ids = sectorSize / 4;
  const u32 = (at: number) => (at + 4 <= file.length ? view.getUint32(at, true) : FREE_SECTOR);
  const offset = (sector: number) => (sector + 1) * sectorSize;

  const fatSectors: number[] = [];
  for (let i = 0; i < HEADER_DIFAT; i++) fatSectors.push(u32(76 + i * 4));
  const seen = new Set<number>();
  for (let at = view.getUint32(68, true); at < DIFAT_SECTOR && !seen.has(at); at = u32(offset(at) + (ids - 1) * 4)) {
    seen.add(at);
    for (let i = 0; i < ids - 1; i++) fatSectors.push(u32(offset(at) + i * 4));
  }
  const fat = fatSectors.filter(sector => sector < DIFAT_SECTOR).flatMap(sector => Array.from({ length: ids }, (_, i) => u32(offset(sector) + i * 4)));
  const chain = (first: number, table: number[]): number[] => {
    const out: number[] = [], used = new Set<number>();
    for (let at = first; at < DIFAT_SECTOR && !used.has(at); at = table[at] ?? END_OF_CHAIN) { used.add(at); out.push(at); }
    return out;
  };
  const gather = (source: Uint8Array, starts: number[], unit: number): Uint8Array => {
    const out = new Uint8Array(starts.length * unit);
    starts.forEach((start, i) => out.set(source.subarray(start, start + unit), i * unit));
    return out;
  };
  const read = (first: number) => gather(file, chain(first, fat).map(offset), sectorSize);

  const directory = read(view.getUint32(48, true)), entries = new DataView(directory.buffer);
  const miniFat = read(view.getUint32(60, true)), miniView = new DataView(miniFat.buffer);
  const miniTable = Array.from({ length: miniFat.length / 4 }, (_, i) => miniView.getUint32(i * 4, true));
  if (directory.length < ENTRY_SIZE) return null;
  const miniStream = read(entries.getUint32(116, true));

  const visited = new Set<number>();
  const load = (index: number): StorageNode | StreamNode => {
    const at = index * ENTRY_SIZE, length = Math.min(MAX_NAME, Math.max(0, entries.getUint16(at + 64, true) / 2 - 1));
    const name = String.fromCharCode(...Array.from({ length }, (_, i) => entries.getUint16(at + i * 2, true)));
    const first = entries.getUint32(at + 116, true), size = entries.getUint32(at + 120, true);
    if (directory[at + 66] === TYPE_STREAM) {
      const data = size < cutoff ? gather(miniStream, chain(first, miniTable).map(sector => sector * miniSize), miniSize) : read(first);
      return { kind: 'stream', name, data, size: Math.min(size, data.length) };
    }
    const node = newStorage(name);
    node.clsid = directory.slice(at + 80, at + 96);
    node.stateBits = entries.getUint32(at + 96, true);
    node.created = entries.getBigUint64(at + 100, true);
    node.modified = entries.getBigUint64(at + 108, true);
    const siblings = [entries.getUint32(at + 76, true)];
    while (siblings.length) {
      const next = siblings.pop()!;
      if (next === NO_ENTRY || visited.has(next) || (next + 1) * ENTRY_SIZE > directory.length) continue;
      visited.add(next);
      siblings.push(entries.getUint32(next * ENTRY_SIZE + 68, true), entries.getUint32(next * ENTRY_SIZE + 72, true));
      const child = load(next);
      node.children.set(nameKey(child.name), child);
    }
    return node;
  };
  visited.add(0);
  const root = load(0);
  return root.kind === 'storage' ? root : null;
}

export function writeCompoundFile(root: StorageNode): Uint8Array {
  const sectors: Uint8Array[] = [], fat: number[] = [];
  const append = (data: Uint8Array): number => {
    if (!data.length) return END_OF_CHAIN;
    const first = sectors.length;
    for (let at = 0; at < data.length; at += SECTOR) {
      const sector = new Uint8Array(SECTOR);
      sector.set(data.subarray(at, at + SECTOR));
      sectors.push(sector);
      fat.push(at + SECTOR < data.length ? sectors.length : END_OF_CHAIN);
    }
    return first;
  };

  // Directory entries, each storage's children as a balanced tree
  interface Entry { node: StorageNode | StreamNode; left: number; right: number; child: number; color: number; first: number; size: number }
  const entries: Entry[] = [], mini: Uint8Array[] = [], miniFat: number[] = [];
  const add = (node: StorageNode | StreamNode): number => entries.push({ node, left: NO_ENTRY, right: NO_ENTRY, child: NO_ENTRY, color: BLACK, first: 0, size: 0 }) - 1;
  const build = (parent: number): void => {
    const node = entries[parent].node;
    if (node.kind !== 'storage') return;
    const order = [...node.children.values()].sort((a, b) => {
      const x = nameKey(a.name), y = nameKey(b.name);
      return x.length - y.length || (x < y ? -1 : 1);
    }).map(add);
    const redDepth = Math.floor(Math.log2(order.length + 1)); // an incomplete last level is red
    const tree = (from: number, to: number, depth: number): number => {
      if (from >= to) return NO_ENTRY;
      const middle = (from + to) >> 1, entry = entries[order[middle]];
      entry.left = tree(from, middle, depth + 1);
      entry.right = tree(middle + 1, to, depth + 1);
      if (depth === redDepth) entry.color = RED;
      return order[middle];
    };
    entries[parent].child = tree(0, order.length, 0);
    order.forEach(build);
  };
  build(add(root));

  for (const entry of entries) {
    if (entry.node.kind !== 'stream') continue;
    const data = streamContents(entry.node);
    entry.size = data.length;
    if (!data.length) entry.first = END_OF_CHAIN;
    else if (data.length >= MINI_CUTOFF) entry.first = append(data);
    else {
      entry.first = mini.length;
      for (let at = 0; at < data.length; at += MINI_SECTOR) {
        const part = new Uint8Array(MINI_SECTOR);
        part.set(data.subarray(at, at + MINI_SECTOR));
        mini.push(part);
        miniFat.push(at + MINI_SECTOR < data.length ? mini.length : END_OF_CHAIN);
      }
    }
  }
  const miniStream = new Uint8Array(mini.length * MINI_SECTOR);
  mini.forEach((part, i) => miniStream.set(part, i * MINI_SECTOR));
  entries[0].first = append(miniStream);
  entries[0].size = miniStream.length;
  while (miniFat.length % IDS_PER_SECTOR) miniFat.push(FREE_SECTOR);
  const miniFatFirst = append(new Uint8Array(Uint32Array.from(miniFat).buffer));

  const directory = new Uint8Array(Math.ceil(entries.length * ENTRY_SIZE / SECTOR) * SECTOR), view = new DataView(directory.buffer);
  for (let i = 0; i < directory.length / ENTRY_SIZE; i++) {
    const at = i * ENTRY_SIZE, entry = entries[i];
    view.setUint32(at + 68, entry?.left ?? NO_ENTRY, true);
    view.setUint32(at + 72, entry?.right ?? NO_ENTRY, true);
    view.setUint32(at + 76, entry?.child ?? NO_ENTRY, true);
    if (!entry) continue;
    const name = i ? entry.node.name.slice(0, MAX_NAME) : 'Root Entry';
    for (let k = 0; k < name.length; k++) view.setUint16(at + k * 2, name.charCodeAt(k), true);
    view.setUint16(at + 64, (name.length + 1) * 2, true);
    directory[at + 66] = !i ? TYPE_ROOT : entry.node.kind === 'storage' ? TYPE_STORAGE : TYPE_STREAM;
    directory[at + 67] = entry.color;
    if (entry.node.kind === 'storage') {
      directory.set(entry.node.clsid, at + 80);
      view.setUint32(at + 96, entry.node.stateBits, true);
      if (i) view.setBigUint64(at + 100, entry.node.created, true);
      view.setBigUint64(at + 108, entry.node.modified, true);
    }
    view.setUint32(at + 116, entry.first, true);
    view.setUint32(at + 120, entry.size, true);
  }
  const directoryFirst = append(directory);

  // The allocation table describes its own sectors too
  let fatCount = 0, difatCount = 0;
  for (;;) {
    const total = sectors.length + fatCount + difatCount, needed = Math.ceil(total / IDS_PER_SECTOR);
    const extra = Math.ceil(Math.max(0, needed - HEADER_DIFAT) / (IDS_PER_SECTOR - 1));
    if (needed === fatCount && extra === difatCount) break;
    fatCount = needed;
    difatCount = extra;
  }
  const fatFirst = sectors.length, difatFirst = fatFirst + fatCount;
  for (let i = 0; i < fatCount; i++) fat.push(FAT_SECTOR);
  for (let i = 0; i < difatCount; i++) fat.push(DIFAT_SECTOR);
  while (fat.length < fatCount * IDS_PER_SECTOR) fat.push(FREE_SECTOR);
  const table = new Uint8Array(Uint32Array.from(fat).buffer);

  const file = new Uint8Array(HEADER_SIZE + (difatFirst + difatCount) * SECTOR), header = new DataView(file.buffer);
  file.set(SIGNATURE);
  header.setUint16(24, 0x3E, true); // minor version
  header.setUint16(26, 3, true);
  header.setUint16(28, 0xFFFE, true); // little endian
  header.setUint16(30, Math.log2(SECTOR), true);
  header.setUint16(32, Math.log2(MINI_SECTOR), true);
  header.setUint32(44, fatCount, true);
  header.setUint32(48, directoryFirst, true);
  header.setUint32(56, MINI_CUTOFF, true);
  header.setUint32(60, miniFatFirst, true);
  header.setUint32(64, miniFat.length / IDS_PER_SECTOR, true);
  header.setUint32(68, difatCount ? difatFirst : END_OF_CHAIN, true);
  header.setUint32(72, difatCount, true);
  for (let i = 0; i < HEADER_DIFAT; i++) header.setUint32(76 + i * 4, i < fatCount ? fatFirst + i : FREE_SECTOR, true);
  sectors.forEach((sector, i) => file.set(sector, HEADER_SIZE + i * SECTOR));
  file.set(table, HEADER_SIZE + fatFirst * SECTOR);
  for (let i = 0; i < difatCount; i++) {
    const at = HEADER_SIZE + (difatFirst + i) * SECTOR;
    for (let k = 0; k < IDS_PER_SECTOR - 1; k++) {
      const index = HEADER_DIFAT + i * (IDS_PER_SECTOR - 1) + k;
      header.setUint32(at + k * 4, index < fatCount ? fatFirst + index : FREE_SECTOR, true);
    }
    header.setUint32(at + SECTOR - 4, i + 1 < difatCount ? difatFirst + i + 1 : END_OF_CHAIN, true);
  }
  return file;
}
