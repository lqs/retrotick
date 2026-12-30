import type { Emulator } from '../../emulator';
import { ComClass } from '../com-class';
import { fileTimeNow, unknownMethods, writeU64, type Counted } from './com-helpers';
import { copyNode, nameKey, newStorage, newStream, resizeStream, writeCompoundFile, type StorageNode, type StreamNode } from './compound-file';
import {
  E_NOTIMPL, IID_IENUMSTATSTG, IID_ISTORAGE, SIZEOF_GUID, SIZEOF_STATSTG, STATFLAG_NONAME, STGM_CONVERT, STGM_CREATE, STGM_READWRITE,
  STGM_TRANSACTED, STGM_WRITE, STGTY_STORAGE, STGTY_STREAM, STG_E_ACCESSDENIED, STG_E_FILEALREADYEXISTS, STG_E_FILENOTFOUND, S_FALSE, S_OK,
} from './constants';
import { writeStat, type Streams } from './stream';

type Node = StorageNode | StreamNode;

/** What a storage object stands for; `commit` hands the contents on to the file or the storage around it */
interface OpenStorage extends Counted { node: StorageNode; original: StorageNode; mode: number; label?: string; commit: () => void; closed?: () => void }
interface Enumerator extends Counted { nodes: Node[]; position: number }

const STGMOVE_COPY = 1;
const isTransacted = (mode: number) => (mode & STGM_TRANSACTED) !== 0;
const canWrite = (mode: number) => (mode & (STGM_WRITE | STGM_READWRITE)) !== 0;

export class Storages {
  readonly storages: ComClass<OpenStorage>;
  private readonly enumerators: ComClass<Enumerator>;

  constructor(private readonly emu: Emulator, streams: Streams) {
    const { memory } = emu;
    const nameAt = (index: number) => memory.readUTF16String(emu.readArg(index));
    const stat = (at: number, node: Node, mode: number, name: string | null) => {
      writeStat(emu, at, name, node.kind === 'storage' ? STGTY_STORAGE : STGTY_STREAM, node.kind === 'stream' ? node.size : 0, mode);
      if (node.kind !== 'storage') return;
      writeU64(emu, at + 16, node.modified);
      writeU64(emu, at + 24, node.created);
      writeU64(emu, at + 32, node.modified);
      memory.copyFrom(at + 48, node.clsid);
      memory.writeU32(at + 64, node.stateBits);
    };
    /** Make an element; an existing one is replaced when the mode allows it */
    const create = <T extends Node>(parent: OpenStorage, node: T, result: number, open: (node: T) => number): number => {
      const key = nameKey(node.name), mode = emu.readArg(2);
      memory.writeU32(result, 0);
      if (!canWrite(parent.mode)) return STG_E_ACCESSDENIED;
      if (parent.node.children.has(key) && !(mode & (STGM_CREATE | STGM_CONVERT))) return STG_E_FILEALREADYEXISTS;
      parent.node.children.set(key, node);
      memory.writeU32(result, open(node));
      return S_OK;
    };
    const openChild = (parent: OpenStorage, node: StorageNode, mode: number): number =>
      this.open(node, mode, () => { parent.node.children.set(nameKey(node.name), node); });

    this.enumerators = new ComClass(emu, 'IEnumSTATSTG', [3, 1, 1, 4, 2, 1, 2], get => ({
      ...unknownMethods(emu, [IID_IENUMSTATSTG], get, (_, address) => this.enumerators.delete(address)),
      3: () => { // Next(count, results, fetched)
        const list = get(), count = emu.readArg(1), nodes = list.nodes.slice(list.position, list.position + count);
        nodes.forEach((node, i) => stat(emu.readArg(2) + i * SIZEOF_STATSTG, node, 0, node.name));
        list.position += nodes.length;
        if (emu.readArg(3)) memory.writeU32(emu.readArg(3), nodes.length);
        return nodes.length === count ? S_OK : S_FALSE;
      },
      4: () => {
        const list = get(), wanted = list.position + emu.readArg(1);
        list.position = Math.min(wanted, list.nodes.length);
        return wanted <= list.nodes.length ? S_OK : S_FALSE;
      },
      5: () => { get().position = 0; return S_OK; },
      6: () => { memory.writeU32(emu.readArg(1), this.enumerators.create({ ...get(), references: 1 })); return S_OK; },
    }));

    this.storages = new ComClass(emu, 'IStorage', [3, 1, 1, 6, 6, 6, 7, 5, 5, 2, 1, 5, 2, 3, 5, 2, 3, 3], get => ({
      ...unknownMethods(emu, [IID_ISTORAGE], get, (storage, address) => {
        this.storages.delete(address);
        if (canWrite(storage.mode) && !isTransacted(storage.mode)) storage.commit();
        storage.closed?.();
      }),
      // CreateStream, OpenStream, CreateStorage(name, mode, reserved, reserved, result)
      3: () => create(get(), newStream(nameAt(1)), emu.readArg(5), node => streams.open(node, emu.readArg(2))),
      4: () => { // OpenStream(name, reserved, mode, reserved, result)
        const node = get().node.children.get(nameKey(nameAt(1)));
        memory.writeU32(emu.readArg(5), node?.kind === 'stream' ? streams.open(node, emu.readArg(3)) : 0);
        return node?.kind === 'stream' ? S_OK : STG_E_FILENOTFOUND;
      },
      5: () => {
        const parent = get(), node = newStorage(nameAt(1));
        node.created = node.modified = fileTimeNow();
        return create(parent, node, emu.readArg(5), made => openChild(parent, made, emu.readArg(2)));
      },
      6: () => { // OpenStorage(name, priority, mode, exclude, reserved, result)
        const parent = get(), node = emu.readArg(1) ? parent.node.children.get(nameKey(nameAt(1))) : undefined;
        memory.writeU32(emu.readArg(6), node?.kind === 'storage' ? openChild(parent, node, emu.readArg(3)) : 0);
        return node?.kind === 'storage' ? S_OK : STG_E_FILENOTFOUND;
      },
      7: () => { // CopyTo(excluded count, excluded interfaces, excluded names, target)
        const target = this.storages.get(emu.readArg(4)), source = get().node;
        if (!target) return E_NOTIMPL;
        const merge = (from: StorageNode, to: StorageNode) => {
          to.clsid = from.clsid.slice();
          to.stateBits = from.stateBits;
          for (const [key, child] of from.children) {
            const present = to.children.get(key);
            if (child.kind === 'storage' && present?.kind === 'storage') merge(child, present);
            else to.children.set(key, copyNode(child));
          }
        };
        merge(source, target.node);
        return S_OK;
      },
      8: () => { // MoveElementTo(name, target, new name, flags)
        const { node } = get(), key = nameKey(nameAt(1)), child = node.children.get(key), target = this.storages.get(emu.readArg(2));
        if (!child) return STG_E_FILENOTFOUND;
        if (!target) return E_NOTIMPL;
        const moved = copyNode(child);
        moved.name = nameAt(3);
        target.node.children.set(nameKey(moved.name), moved);
        if (!(emu.readArg(4) & STGMOVE_COPY)) node.children.delete(key);
        return S_OK;
      },
      9: () => { // Commit(flags)
        const storage = get();
        if (!canWrite(storage.mode)) return STG_E_ACCESSDENIED;
        storage.node.modified = fileTimeNow();
        if (isTransacted(storage.mode)) storage.original = copyNode(storage.node);
        storage.commit();
        return S_OK;
      },
      10: () => { // Revert
        const storage = get();
        if (isTransacted(storage.mode)) Object.assign(storage.node, copyNode(storage.original));
        return S_OK;
      },
      11: () => { // EnumElements(reserved, reserved, reserved, result)
        memory.writeU32(emu.readArg(4), this.enumerators.create({ nodes: [...get().node.children.values()], position: 0, references: 1 }));
        return S_OK;
      },
      12: () => (get().node.children.delete(nameKey(nameAt(1))) ? S_OK : STG_E_FILENOTFOUND),
      13: () => { // RenameElement(name, new name)
        const { children } = get().node, key = nameKey(nameAt(1)), node = children.get(key), name = nameAt(2);
        if (!node) return STG_E_FILENOTFOUND;
        if (children.has(nameKey(name))) return STG_E_ACCESSDENIED;
        children.delete(key);
        node.name = name;
        children.set(nameKey(name), node);
        return S_OK;
      },
      14: () => S_OK, // SetElementTimes
      15: () => { get().node.clsid = memory.slice(emu.readArg(1), SIZEOF_GUID).slice(); return S_OK; },
      16: () => { // SetStateBits(bits, mask)
        const { node } = get(), mask = emu.readArg(2);
        node.stateBits = ((node.stateBits & ~mask) | (emu.readArg(1) & mask)) >>> 0;
        return S_OK;
      },
      17: () => { // Stat(result, flags)
        const storage = get();
        stat(emu.readArg(1), storage.node, storage.mode, emu.readArg(2) & STATFLAG_NONAME ? null : storage.label ?? storage.node.name);
        return S_OK;
      },
    }));
  }

  /** An object for a storage. One in transacted mode works on a copy until it is committed. */
  open(original: StorageNode, mode: number, commit: () => void, label?: string, closed?: () => void): number {
    if (!isTransacted(mode)) return this.storages.create({ node: original, original, mode, label, references: 1, commit, closed });
    const storage: OpenStorage = {
      node: copyNode(original), original: copyNode(original), mode, label, references: 1, closed,
      commit: () => { Object.assign(original, copyNode(storage.node)); commit(); },
    };
    return this.storages.create(storage);
  }

  openFile(root: StorageNode, mode: number, path: string, closed?: () => void): number {
    return this.open(root, mode, () => { this.emu.fs.writeFile(path, writeCompoundFile(root)); }, path, closed);
  }

  openBytes(root: StorageNode, mode: number, bytes: StreamNode): number {
    return this.open(root, mode, () => {
      const file = writeCompoundFile(root);
      resizeStream(bytes, file.length);
      bytes.data.set(file);
    });
  }
}
