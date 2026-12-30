import type { Emulator } from '../../emulator';
import { ComClass } from '../com-class';
import { allocWideString, unknownMethods, writeU64, type Counted } from './com-helpers';
import { resizeStream, type StreamNode } from './compound-file';
import {
  IID_ILOCKBYTES, IID_ISEQUENTIALSTREAM, IID_ISTREAM, S_OK, SIZEOF_STATSTG, STATFLAG_NONAME, STGTY_LOCKBYTES, STGTY_STREAM,
  STG_E_INVALIDFUNCTION,
} from './constants';

const STREAM_SEEK_SET = 0, STREAM_SEEK_CUR = 1, STREAM_SEEK_END = 2;

interface OpenStream extends Counted { node: StreamNode; position: number; mode: number; memory?: number; released?: () => void }
interface LockBytes extends Counted { node: StreamNode; memory?: number }

/** STATSTG without the fields that only storages have */
export function writeStat(emu: Emulator, at: number, name: string | null, type: number, size: number, mode: number): void {
  for (let i = 0; i < SIZEOF_STATSTG; i += 4) emu.memory.writeU32(at + i, 0);
  if (name !== null) emu.memory.writeU32(at, allocWideString(emu, name));
  emu.memory.writeU32(at + 4, type);
  writeU64(emu, at + 8, size);
  emu.memory.writeU32(at + 40, mode);
}

/** IStream and ILockBytes over bytes that the emulator keeps */
export class Streams {
  readonly streams: ComClass<OpenStream>;
  readonly lockBytes: ComClass<LockBytes>;

  constructor(private readonly emu: Emulator) {
    const { memory } = emu;
    const read = (node: StreamNode, position: number, to: number, count: number, done: number): number => {
      const bytes = node.data.subarray(Math.min(position, node.size), Math.min(node.size, position + count));
      memory.copyFrom(to, bytes);
      if (done) memory.writeU32(done, bytes.length);
      return bytes.length;
    };
    const write = (node: StreamNode, position: number, from: number, count: number, done: number): void => {
      if (position + count > node.size) resizeStream(node, position + count);
      node.data.set(memory.slice(from, count), position);
      if (done) memory.writeU32(done, count);
    };

    // The rest of the arguments follows `this`; 64-bit ones take two places
    this.streams = new ComClass(emu, 'IStream', [3, 1, 1, 4, 4, 5, 3, 6, 2, 1, 6, 6, 3, 2], get => ({
      ...unknownMethods(emu, [IID_ISTREAM, IID_ISEQUENTIALSTREAM], get, (stream, address) => { this.streams.delete(address); stream.released?.(); }),
      3: () => { // Read(buffer, count, done)
        const stream = get();
        stream.position += read(stream.node, stream.position, emu.readArg(1), emu.readArg(2), emu.readArg(3));
        return S_OK;
      },
      4: () => { // Write(buffer, count, done)
        const stream = get(), count = emu.readArg(2);
        write(stream.node, stream.position, emu.readArg(1), count, emu.readArg(3));
        stream.position += count;
        return S_OK;
      },
      5: () => { // Seek(distance, origin, position)
        const stream = get(), distance = (emu.readArg(2) | 0) * 0x100000000 + emu.readArg(1), origin = emu.readArg(3), result = emu.readArg(4);
        if (origin > STREAM_SEEK_END) return STG_E_INVALIDFUNCTION;
        const position = distance + (origin === STREAM_SEEK_SET ? 0 : origin === STREAM_SEEK_CUR ? stream.position : stream.node.size);
        if (position < 0) return STG_E_INVALIDFUNCTION;
        stream.position = position;
        if (result) writeU64(emu, result, position);
        return S_OK;
      },
      6: () => { resizeStream(get().node, emu.readArg(1)); return S_OK; },
      7: () => { // CopyTo(stream, count, read, written)
        const stream = get(), target = this.streams.get(emu.readArg(1)), count = emu.readArg(3) ? stream.node.size : emu.readArg(2);
        const results = [emu.readArg(4), emu.readArg(5)];
        const bytes = stream.node.data.slice(Math.min(stream.position, stream.node.size), Math.min(stream.node.size, stream.position + count));
        const finish = () => {
          stream.position += bytes.length;
          for (const at of results) if (at) writeU64(emu, at, bytes.length);
          return S_OK;
        };
        if (target) {
          const end = target.position + bytes.length;
          if (end > target.node.size) resizeStream(target.node, end);
          target.node.data.set(bytes, target.position);
          target.position = end;
          return finish();
        }
        // A stream of the program's own
        const object = emu.readArg(1), buffer = emu.allocHeap(bytes.length + 4);
        memory.copyFrom(buffer, bytes);
        const writeMethod = memory.readU32(memory.readU32(object) + 4 * 4);
        emu.tailCall(writeMethod, [object, buffer, bytes.length, buffer + bytes.length], () => finish());
        return undefined;
      },
      8: () => S_OK, 9: () => S_OK, 10: () => S_OK, 11: () => S_OK, // Commit, Revert, LockRegion, UnlockRegion
      12: () => { // Stat(result, flags)
        const { node, mode } = get();
        writeStat(emu, emu.readArg(1), emu.readArg(2) & STATFLAG_NONAME ? null : node.name, STGTY_STREAM, node.size, mode);
        return S_OK;
      },
      13: () => { memory.writeU32(emu.readArg(1), this.streams.create({ ...get(), references: 1, released: undefined })); return S_OK; },
    }));

    this.lockBytes = new ComClass(emu, 'ILockBytes', [3, 1, 1, 6, 6, 1, 3, 6, 6, 3], get => ({
      ...unknownMethods(emu, [IID_ILOCKBYTES], get, (_, address) => this.lockBytes.delete(address)),
      3: () => { read(get().node, emu.readArg(1), emu.readArg(3), emu.readArg(4), emu.readArg(5)); return S_OK; },
      4: () => { write(get().node, emu.readArg(1), emu.readArg(3), emu.readArg(4), emu.readArg(5)); return S_OK; },
      5: () => S_OK,
      6: () => { resizeStream(get().node, emu.readArg(1)); return S_OK; },
      7: () => S_OK, 8: () => S_OK,
      9: () => { writeStat(emu, emu.readArg(1), null, STGTY_LOCKBYTES, get().node.size, 0); return S_OK; },
    }));
  }

  open(node: StreamNode, mode: number, released?: () => void): number {
    return this.streams.create({ node, mode, position: 0, references: 1, released });
  }

  /** Bytes of a global memory block, for the calls that take one; a new block when there is none */
  fromGlobal(handle: number): StreamNode {
    const { emu } = this, size = handle ? emu.heapSize(handle) : 0;
    return { kind: 'stream', name: '', data: handle ? emu.memory.slice(handle, size).slice() : new Uint8Array(0), size };
  }

  /** A global memory block with the present contents */
  toGlobal({ data, size }: StreamNode): number {
    const handle = this.emu.allocHeap(Math.max(1, size));
    this.emu.memory.copyFrom(handle, data.subarray(0, size));
    return handle;
  }
}
