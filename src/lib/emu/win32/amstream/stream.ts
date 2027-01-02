import type { Emulator } from '../../emulator';
import { ComClass } from '../com-class';
import { directDrawOf } from '../ddraw';
import { addressOf, beforeAccess, pixelsChanged, type Surface } from '../ddraw/context';
import { boundsOf, drawImage, readRect, type Rect } from '../ddraw/pixels';
import { SIZEOF_DDSURFACEDESC, readPixelFormat, readSurfaceDesc, writeSurfaceDesc } from '../ddraw/surface-desc';
import { paletteOf, presentSurface } from '../ddraw/surface';
import {
  COMPSTAT_ABORT, COMPSTAT_WAIT, E_NOINTERFACE, E_NOTIMPL, E_POINTER, IID_IDIRECTDRAWSTREAMSAMPLE, IID_ISTREAMSAMPLE, IID_IUNKNOWN, INFINITE,
  MSPID_PRIMARYVIDEO, MS_E_BUSY, MS_E_NOSTREAM, MS_E_NOTRUNNING, MS_S_ENDOFSTREAM, MS_S_PENDING, SSUPDATE_ASYNC, SSUPDATE_CONTINUOUS, STREAMTYPE_READ, S_OK,
} from './constants';
import { MEDIA_STREAM_INTERFACES, directDrawAddress, streamDesc, writePurpose, writeStreamTime, type MediaStream } from './index';

const SIZEOF_POINTER = 4;
// Stack arguments of the IDirectDrawMediaStream and IDirectDrawStreamSample methods
const STREAM_ARGS = [3, 1, 1, 2, 3, 3, 3, 4, 2, 5, 3, 2, 2, 5, 2];
const SAMPLE_ARGS = [3, 1, 1, 2, 4, 3, 5, 3, 3, 2];
const UPDATE_ARGS = SAMPLE_ARGS[6], STATUS_ARGS = SAMPLE_ARGS[7];

/** A surface that gets one picture of a stream after the other */
interface Sample {
  references: number;
  stream: MediaStream;
  surface: Surface;
  surfaceAddress: number;
  area: Rect;
  start: number; end: number; // ms
  status: number;
  timer: ReturnType<typeof setTimeout> | null;
  waiting: (() => void)[];
}

export function createStreams(emu: Emulator): ComClass<MediaStream> {
  const { memory } = emu, { ctx, factory } = directDrawOf(emu);

  /** Draw the frame that is due into the surface */
  const show = (sample: Sample, frame: number): number => {
    const { surface } = sample, { movie } = sample.stream.owner;
    if (!movie?.video || !movie.pixels) return MS_S_ENDOFSTREAM;
    movie.decode(frame);
    beforeAccess(ctx, surface);
    drawImage(memory, surface, sample.area, { pixels: movie.pixels, width: movie.video.width, height: movie.video.height }, paletteOf(ctx, surface));
    pixelsChanged(surface);
    presentSurface(ctx, surface, sample.area);
    sample.start = frame * movie.frameMs;
    sample.end = sample.start + movie.frameMs;
    return S_OK;
  };

  const finish = (sample: Sample, status: number): void => {
    sample.timer = null;
    sample.status = status;
    for (const resume of sample.waiting.splice(0)) resume();
  };

  const updateLater = (sample: Sample, event: number, continuous: boolean): number => {
    const { movie } = sample.stream.owner, next = movie?.takeFrame();
    if (!next) {
      finish(sample, MS_S_ENDOFSTREAM);
      if (event) emu._signalEvent?.(event);
      return MS_S_ENDOFSTREAM;
    }
    sample.status = MS_S_PENDING;
    sample.timer = setTimeout(() => {
      if (emu.halted) return;
      finish(sample, show(sample, next.frame));
      if (event) emu._signalEvent?.(event);
      if (continuous && movie!.running) updateLater(sample, event, true);
    }, next.delay);
    return MS_S_PENDING;
  };

  const update = (sample: Sample): number | undefined => { // Update(this, flags, event, callback, data)
    const flags = emu.readArg(1), event = emu.readArg(2);
    if (emu.readArg(3)) return E_NOTIMPL;
    const { movie } = sample.stream.owner;
    if (!movie) return MS_E_NOSTREAM;
    if (sample.timer !== null) return MS_E_BUSY;
    if (!movie.running) return MS_E_NOTRUNNING;
    if (event || flags & (SSUPDATE_ASYNC | SSUPDATE_CONTINUOUS)) return updateLater(sample, event, (flags & SSUPDATE_CONTINUOUS) !== 0);
    const next = movie.takeFrame();
    if (!next) return (sample.status = MS_S_ENDOFSTREAM);
    return ctx.display.waitThen(next.delay, () => (sample.status = show(sample, next.frame)), UPDATE_ARGS * 4);
  };

  const completionStatus = (sample: Sample): number | undefined => { // CompletionStatus(this, flags, ms)
    const flags = emu.readArg(1), ms = emu.readArg(2);
    if (sample.timer === null) return sample.status;
    if (flags & COMPSTAT_ABORT) { clearTimeout(sample.timer); finish(sample, S_OK); return S_OK; }
    if (!(flags & COMPSTAT_WAIT) || !ms) return MS_S_PENDING;
    const resume = emu.parkThen(() => sample.status, STATUS_ARGS * 4);
    if (!resume) return MS_S_PENDING;
    let done = false;
    const once = (): void => { if (!done) { done = true; resume(); } };
    sample.waiting.push(once);
    if (ms !== INFINITE) setTimeout(once, ms);
    return undefined;
  };

  const samples = new ComClass<Sample>(emu, 'IDirectDrawStreamSample', SAMPLE_ARGS, get => ({
    0: () => { // QueryInterface(this, iid, out)
      const known = [IID_IUNKNOWN, IID_ISTREAMSAMPLE, IID_IDIRECTDRAWSTREAMSAMPLE].includes(memory.readU32(emu.readArg(1)));
      if (known) get().references++;
      memory.writeU32(emu.readArg(2), known ? emu.readArg(0) : 0);
      return known ? S_OK : E_NOINTERFACE;
    },
    1: () => ++get().references,
    2: () => {
      const sample = get();
      if (!sample.references) return 0;
      if (--sample.references) return sample.references;
      if (sample.timer !== null) { clearTimeout(sample.timer); finish(sample, S_OK); }
      const { identity } = sample.surface;
      identity.references--;
      if (identity.references <= 0) factory.destroy(sample.surface);
      return 0;
    },
    3: () => { // GetMediaStream(this, out)
      if (!emu.readArg(1)) return E_POINTER;
      get().stream.references++;
      memory.writeU32(emu.readArg(1), get().stream.address);
      return S_OK;
    },
    4: () => { // GetSampleTimes(this, start, end, current)
      const { start, end, stream } = get();
      [start, end, stream.owner.movie?.timeMs ?? 0].forEach((time, i) => writeStreamTime(emu, emu.readArg(1 + i), time));
      return S_OK;
    },
    5: () => E_NOTIMPL, // SetSampleTimes: only for streams that are written
    6: () => update(get()),
    7: () => completionStatus(get()),
    8: () => { // GetSurface(this, out, rect)
      const { surface, surfaceAddress, area } = get(), out = emu.readArg(1), rect = emu.readArg(2);
      if (out) { surface.identity.references++; memory.writeU32(out, surfaceAddress); }
      if (rect) [area.left, area.top, area.right, area.bottom].forEach((value, i) => memory.writeU32(rect + i * 4, value));
      return S_OK;
    },
    9: () => { // SetRect(this, rect)
      if (!emu.readArg(1)) return E_POINTER;
      get().area = readRect(memory, emu.readArg(1));
      return S_OK;
    },
  }));

  let descBuffer = 0;
  const createSurface = (stream: MediaStream): number => {
    const desc = streamDesc(emu, stream);
    if (!desc || !stream.directDraw) return 0;
    const buffer = (descBuffer ||= emu.allocHeap(SIZEOF_DDSURFACEDESC + SIZEOF_POINTER)), out = buffer + SIZEOF_DDSURFACEDESC;
    memory.writeU32(buffer, SIZEOF_DDSURFACEDESC);
    memory.writeU32(out, 0);
    writeSurfaceDesc(memory, buffer, false, desc);
    factory.create(stream.directDraw, 1, buffer, out);
    const address = memory.readU32(out);
    return address;
  };

  const createSample = (stream: MediaStream, given: number, rect: number, out: number): number => {
    if (!out) return E_POINTER;
    memory.writeU32(out, 0);
    if (!stream.directDraw || !streamDesc(emu, stream)) return MS_E_NOSTREAM;
    const surfaceAddress = given || createSurface(stream), surface = ctx.surfaces.get(surfaceAddress)?.object;
    if (!surface) return E_POINTER;
    if (given) surface.identity.references++;
    memory.writeU32(out, samples.create({
      references: 1, stream, surface, surfaceAddress: given || addressOf(ctx.surfaces, surface, 1), area: rect ? readRect(memory, rect) : boundsOf(surface),
      start: 0, end: 0, status: S_OK, timer: null, waiting: [],
    }));
    return S_OK;
  };

  return new ComClass<MediaStream>(emu, 'IDirectDrawMediaStream', STREAM_ARGS, get => ({
    0: () => { // QueryInterface(this, iid, out)
      const stream = get(), iid = memory.readU32(emu.readArg(1));
      const known = MEDIA_STREAM_INTERFACES.slice(0, stream.purpose === MSPID_PRIMARYVIDEO ? undefined : -1).includes(iid);
      if (known) stream.references++;
      memory.writeU32(emu.readArg(2), known ? emu.readArg(0) : 0);
      return known ? S_OK : E_NOINTERFACE;
    },
    1: () => ++get().references,
    2: () => (get().references = Math.max(0, get().references - 1)),
    3: () => { // GetMultiMediaStream(this, out)
      if (!emu.readArg(1)) return E_POINTER;
      get().owner.references++;
      memory.writeU32(emu.readArg(1), get().owner.address);
      return S_OK;
    },
    4: () => { // GetInformation(this, purpose, type)
      writePurpose(emu, emu.readArg(1), get().purpose);
      if (emu.readArg(2)) memory.writeU32(emu.readArg(2), STREAMTYPE_READ);
      return S_OK;
    },
    5: () => E_NOTIMPL, // SetSameFormat
    6: () => createSample(get(), 0, 0, emu.readArg(2)), // AllocateSample(this, flags, out)
    7: () => E_NOTIMPL, // CreateSharedSample
    8: () => E_NOTIMPL, // SendEndOfStream: only for streams that are written
    9: () => { // GetFormat(this, current, palette, desired, flags)
      const desc = streamDesc(emu, get());
      if (!desc) return MS_E_NOSTREAM;
      for (const address of [emu.readArg(1), emu.readArg(3)]) if (address) writeSurfaceDesc(memory, address, false, desc);
      for (const address of [emu.readArg(2), emu.readArg(4)]) if (address) memory.writeU32(address, 0);
      return S_OK;
    },
    10: () => { // SetFormat(this, desc, palette)
      if (!emu.readArg(1)) return E_POINTER;
      const { formatAddress } = readSurfaceDesc(memory, emu.readArg(1));
      const format = formatAddress ? readPixelFormat(memory, formatAddress) : undefined;
      if (!format || format.depth) return E_NOTIMPL;
      get().format = format;
      return S_OK;
    },
    11: () => { // GetDirectDraw(this, out)
      const { directDraw } = get();
      if (!emu.readArg(1)) return E_POINTER;
      if (directDraw) directDraw.identity.references++;
      memory.writeU32(emu.readArg(1), directDraw ? directDrawAddress(emu, directDraw) : 0);
      return S_OK;
    },
    12: () => { // SetDirectDraw(this, object)
      const object = ctx.directDraws.get(emu.readArg(1))?.object;
      if (object) get().directDraw = object;
      return S_OK;
    },
    13: () => createSample(get(), emu.readArg(1), emu.readArg(2), emu.readArg(4)), // CreateSample(this, surface, rect, flags, out)
    14: () => { writeStreamTime(emu, emu.readArg(1), get().owner.movie?.frameMs ?? 0); return S_OK; }, // GetTimePerFrame
  }));
}
