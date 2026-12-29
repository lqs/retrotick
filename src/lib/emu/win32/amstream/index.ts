import type { Emulator } from '../../emulator';
import { ComClass, Identity } from '../com-class';
import { directDrawOf } from '../ddraw';
import { DDSCAPS_OFFSCREENPLAIN, DDSCAPS_SYSTEMMEMORY } from '../ddraw/constants';
import { addressOf, type DirectDraw } from '../ddraw/context';
import { defaultFormat, type PixelFormat } from '../ddraw/pixels';
import {
  AMMSF_ADDDEFAULTRENDERER, E_NOINTERFACE, E_NOTIMPL, E_POINTER, IID_IAMMULTIMEDIASTREAM, IID_IDIRECTDRAWMEDIASTREAM, IID_IMEDIASTREAM,
  IID_IMULTIMEDIASTREAM, IID_IUNKNOWN, MMSSF_HASCLOCK, MMSSF_SUPPORTSEEK, MSPID_PRIMARYAUDIO, MSPID_PRIMARYVIDEO, MSPID_REST, MS_E_INVALIDSTREAMTYPE,
  MS_E_NOSTREAM, MS_E_PURPOSEID, STG_E_FILENOTFOUND, STREAMSTATE_RUN, STREAMSTATE_STOP, STREAMTYPE_READ, S_FALSE, S_OK, UNITS_PER_MS, VFW_E_CANNOT_RENDER,
} from './constants';
import { Movie } from './movie';
import { createStreams } from './stream';

/** IAMMultiMediaStream: a film and the streams a program wants from it */
export interface MultiMediaStream {
  references: number;
  address: number;
  streams: MediaStream[];
  movie: Movie | null;
}

export interface MediaStream {
  references: number;
  owner: MultiMediaStream;
  purpose: number;
  address: number;
  /** Where to draw, and in which format; only for video */
  directDraw: DirectDraw | null;
  format: PixelFormat | null;
  defaultRenderer: boolean;
}

// Stack arguments of the IAMMultiMediaStream methods
const MULTIMEDIA_ARGS = [3, 1, 1, 3, 3, 3, 2, 2, 2, 2, 3, 2, 4, 2, 2, 5, 3, 4, 2];
const INTERFACES = [IID_IUNKNOWN, IID_IMULTIMEDIASTREAM, IID_IAMMULTIMEDIASTREAM];

export function writeStreamTime(emu: Emulator, address: number, ms: number): void {
  if (!address) return;
  const time = BigInt(Math.round(ms * UNITS_PER_MS));
  emu.memory.writeU32(address, Number(BigInt.asUintN(32, time)));
  emu.memory.writeU32(address + 4, Number(BigInt.asUintN(32, time >> 32n)));
}

export function writePurpose(emu: Emulator, address: number, purpose: number): void {
  if (address) [purpose, ...MSPID_REST].forEach((value, i) => emu.memory.writeU32(address + i * 4, value));
}

/** Creates objects of the class AMMultiMediaStream, which plays films onto DirectDraw surfaces */
export function createMultiMediaStreamFactory(emu: Emulator): (iid: number, out: number) => number {
  const { memory } = emu;
  let mediaStreams: ComClass<MediaStream> | null = null;
  const streamClass = (): ComClass<MediaStream> => (mediaStreams ??= createStreams(emu));

  const addStream = (owner: MultiMediaStream): number => { // AddMediaStream(this, object, purpose, flags, out)
    const object = emu.readArg(1), purpose = memory.readU32(emu.readArg(2)), out = emu.readArg(4);
    if (purpose !== MSPID_PRIMARYVIDEO && purpose !== MSPID_PRIMARYAUDIO) return MS_E_PURPOSEID;
    if (owner.streams.some(s => s.purpose === purpose)) return MS_E_PURPOSEID;
    const directDraw = purpose === MSPID_PRIMARYVIDEO ? directDrawOf(emu).ctx.directDraws.get(object)?.object ?? { identity: new Identity(), primary: null } : null;
    const stream: MediaStream = {
      references: 0, owner, purpose, address: 0, directDraw, format: null, defaultRenderer: (emu.readArg(3) & AMMSF_ADDDEFAULTRENDERER) !== 0,
    };
    stream.address = streamClass().create(stream);
    owner.streams.push(stream);
    if (out) { stream.references++; memory.writeU32(out, stream.address); }
    return S_OK;
  };

  const openFile = (owner: MultiMediaStream): number | undefined => { // OpenFile(this, name, flags)
    if (!emu.readArg(1)) return E_POINTER;
    const path = emu.resolvePath(memory.readUTF16String(emu.readArg(1))), found = emu.fs.findFile(path, emu.additionalFiles);
    if (!found) return STG_E_FILENOTFOUND;
    const withSound = owner.streams.some(s => s.purpose === MSPID_PRIMARYAUDIO && s.defaultRenderer);
    const complete = emu.suspendCall();
    emu.fs.fetchFileData(found, emu.additionalFiles, path).then(
      data => complete(() => {
        if (!data) return STG_E_FILENOTFOUND;
        owner.movie?.stop();
        owner.movie = Movie.open(emu, data, withSound);
        return owner.movie ? S_OK : VFW_E_CANNOT_RENDER;
      }),
      () => complete(() => STG_E_FILENOTFOUND),
    );
    return undefined;
  };

  const objects = new ComClass<MultiMediaStream>(emu, 'IAMMultiMediaStream', MULTIMEDIA_ARGS, get => {
    const give = (index: number, stream: MediaStream | undefined, missing: number): number => {
      const out = emu.readArg(index);
      if (!out) return E_POINTER;
      memory.writeU32(out, stream?.address ?? 0);
      if (!stream) return missing;
      stream.references++;
      return S_OK;
    };
    return {
      0: () => { // QueryInterface(this, iid, out)
        const known = INTERFACES.includes(memory.readU32(emu.readArg(1)));
        if (known) get().references++;
        memory.writeU32(emu.readArg(2), known ? emu.readArg(0) : 0);
        return known ? S_OK : E_NOINTERFACE;
      },
      1: () => ++get().references,
      2: () => {
        const object = get();
        object.references = Math.max(0, object.references - 1);
        if (!object.references) { object.movie?.stop(); object.movie = null; }
        return object.references;
      },
      3: () => { // GetInformation(this, flags, type)
        if (emu.readArg(1)) memory.writeU32(emu.readArg(1), get().movie ? MMSSF_HASCLOCK | MMSSF_SUPPORTSEEK : 0);
        if (emu.readArg(2)) memory.writeU32(emu.readArg(2), STREAMTYPE_READ);
        return S_OK;
      },
      4: () => { // GetMediaStream(this, purpose, out)
        const purpose = memory.readU32(emu.readArg(1));
        return give(2, get().streams.find(s => s.purpose === purpose), MS_E_NOSTREAM);
      },
      5: () => give(2, get().streams[emu.readArg(1)], S_FALSE), // EnumMediaStreams(this, index, out)
      6: () => { // GetState(this, out)
        if (!emu.readArg(1)) return E_POINTER;
        memory.writeU32(emu.readArg(1), get().movie?.running ? STREAMSTATE_RUN : STREAMSTATE_STOP);
        return S_OK;
      },
      7: () => { // SetState(this, state)
        const { movie } = get();
        if (emu.readArg(1) === STREAMSTATE_RUN) movie?.run(); else movie?.stop();
        return S_OK;
      },
      8: () => { writeStreamTime(emu, emu.readArg(1), get().movie?.timeMs ?? 0); return get().movie ? S_OK : S_FALSE; }, // GetTime
      9: () => { writeStreamTime(emu, emu.readArg(1), get().movie?.durationMs ?? 0); return get().movie ? S_OK : S_FALSE; }, // GetDuration
      10: () => { // Seek(this, time)
        const units = (BigInt(emu.readArg(2) | 0) << 32n) | BigInt(emu.readArg(1));
        get().movie?.seek(Number(units) / UNITS_PER_MS);
        return S_OK;
      },
      11: () => E_NOTIMPL, // GetEndOfStreamEventHandle
      12: () => (emu.readArg(1) === STREAMTYPE_READ ? S_OK : MS_E_INVALIDSTREAMTYPE), // Initialize(this, type, flags, graph)
      13: () => { memory.writeU32(emu.readArg(1), 0); return E_NOTIMPL; }, // GetFilterGraph
      14: () => { memory.writeU32(emu.readArg(1), 0); return E_NOTIMPL; }, // GetFilter
      15: () => addStream(get()),
      16: () => openFile(get()),
      17: () => E_NOTIMPL, // OpenMoniker
      18: () => E_NOTIMPL, // Render
    };
  });

  return (iid, out) => {
    if (!out) return E_POINTER;
    const known = INTERFACES.includes(memory.readU32(iid));
    const object: MultiMediaStream = { references: 1, address: 0, streams: [], movie: null };
    if (known) object.address = objects.create(object);
    memory.writeU32(out, object.address);
    return known ? S_OK : E_NOINTERFACE;
  };
}

export const MEDIA_STREAM_INTERFACES = [IID_IUNKNOWN, IID_IMEDIASTREAM, IID_IDIRECTDRAWMEDIASTREAM];

/** The pictures of a stream as a program gets them unless it asked for something else: like the screen */
export function streamDesc(emu: Emulator, stream: MediaStream): { width: number; height: number; pitch: number; format: PixelFormat; caps: number } | null {
  const video = stream.owner.movie?.video;
  if (!video) return null;
  const format = stream.format ?? defaultFormat(directDrawOf(emu).ctx.display.bpp);
  return { width: video.width, height: video.height, pitch: (video.width * (format.bpp >> 3) + 3) & ~3, format, caps: DDSCAPS_SYSTEMMEMORY | DDSCAPS_OFFSCREENPLAIN };
}

export const directDrawAddress = (emu: Emulator, object: DirectDraw): number => addressOf(directDrawOf(emu).ctx.directDraws, object, 1);
