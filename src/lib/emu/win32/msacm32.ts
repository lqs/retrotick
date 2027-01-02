import type { Emulator } from '../emulator';
import * as acm from './msacm-constants';
import { MMSYSERR_INVALFLAG, MMSYSERR_INVALHANDLE, MMSYSERR_INVALPARAM, MMSYSERR_NOERROR, MMSYSERR_NOTSUPPORTED, WAVE_FORMAT_PCM } from './winmm-constants';
import { decodeSamples, readFormat, type SampleFormat } from './winmm-shared';

/** The one driver: it converts PCM sound to other rates, widths and numbers of channels. There are no codecs for compressed sound */
const DRIVER_ID = 1;
const DRIVER_NAMES = ['MS-PCM', 'Microsoft PCM Converter', '', '', 'Converts frequency and bits per sample of PCM audio data.'];
const DRIVER_CLASS = 0x63647561; // 'audc'
const ACM_VERSION = 0x05000000;
const STANDARD_RATES = [8000, 11025, 22050, 44100];

const pcm = (rate: number, bits: number, channels: number): SampleFormat => ({ tag: WAVE_FORMAT_PCM, rate, bits, channels, frameBytes: channels * bits / 8 });
const STANDARD_FORMATS = STANDARD_RATES.flatMap(rate => [8, 16].flatMap(bits => [1, 2].map(channels => pcm(rate, bits, channels))));

const nameOf = ({ rate, bits, channels }: SampleFormat): string =>
  `${(rate / 1000).toFixed(3)} kHz; ${bits} Bit; ${channels === 1 ? 'Mono' : channels === 2 ? 'Stereo' : `${channels} Channels`}`;

interface Conversion { from: SampleFormat; to: SampleFormat }

const isPcm = (format: SampleFormat | null): format is SampleFormat => format?.tag === WAVE_FORMAT_PCM && (format.bits === 8 || format.bits === 16) && format.channels <= 2;

/** Sound in another PCM format; values between two samples are interpolated */
function convert(bytes: Uint8Array, { from, to }: Conversion, room: number): Uint8Array {
  const samples = decodeSamples(bytes, from), length = samples[0].length, step = from.rate / to.rate;
  const frames = Math.min(Math.round(length / step), Math.floor(room / to.frameBytes)), result = new Uint8Array(frames * to.frameBytes), view = new DataView(result.buffer);
  const sources = to.channels >= from.channels ? Array.from({ length: to.channels }, (_, i) => samples[i % from.channels])
    : [samples[0].map((left, i) => (left + samples[1][i]) / 2)];
  sources.forEach((source, channel) => {
    for (let frame = 0; frame < frames; frame++) {
      const place = frame * step, before = Math.floor(place), one = source[Math.min(before, length - 1)], two = source[Math.min(before + 1, length - 1)];
      const value = one + (two - one) * (place - before), at = frame * to.frameBytes + channel * to.bits / 8;
      if (to.bits === 8) view.setUint8(at, Math.max(0, Math.min(0xFF, Math.round(value * 0x80 + 0x80))));
      else view.setInt16(at, Math.max(-0x8000, Math.min(0x7FFF, Math.round(value * 0x8000))), true);
    }
  });
  return result;
}

export function registerMsacm32(emu: Emulator): void {
  const msacm32 = emu.registerDll('MSACM32.DLL'), { memory } = emu, arg = (i: number) => emu.readArg(i);
  const define = (name: string, args: number, handler: () => number | undefined) => msacm32.register(name, args, handler);
  const defineText = (name: string, args: number, handler: (wide: boolean) => number | undefined) => { for (const wide of [false, true]) define(name + (wide ? 'W' : 'A'), args, () => handler(wide)); };
  const writeText = (at: number, text: string, room: number, wide: boolean) => { if (wide) memory.writeUTF16String(at, text.slice(0, room - 1)); else memory.writeCString(at, text.slice(0, room - 1)); };
  const isDriver = (handle: number) => !handle || emu.handles.getType(handle) === 'acmdriver';

  const writeFormat = (at: number, room: number, { tag, channels, rate, bits, frameBytes }: SampleFormat) => {
    memory.writeU16(at, tag);
    memory.writeU16(at + 2, channels);
    memory.writeU32(at + 4, rate);
    memory.writeU32(at + 8, rate * frameBytes);
    memory.writeU16(at + 12, frameBytes);
    memory.writeU16(at + 14, bits);
    if (room >= acm.SIZEOF_PCMWAVEFORMAT + 2) memory.writeU16(at + 16, 0);
  };
  const writeTag = (at: number, wide: boolean) => {
    memory.writeU32(at + acm.TAG_INDEX, 0);
    memory.writeU32(at + acm.TAG_TAG, WAVE_FORMAT_PCM);
    memory.writeU32(at + acm.TAG_FORMAT_SIZE, acm.SIZEOF_PCMWAVEFORMAT);
    memory.writeU32(at + acm.TAG_SUPPORT, acm.ACMDRIVERDETAILS_SUPPORTF_CONVERTER);
    memory.writeU32(at + acm.TAG_FORMATS, STANDARD_FORMATS.length);
    writeText(at + acm.TAG_NAME, 'PCM', acm.TAG_NAME_LENGTH, wide);
  };
  const writeDetails = (at: number, format: SampleFormat, wide: boolean) => {
    memory.writeU32(at + acm.FORMAT_TAG, format.tag);
    memory.writeU32(at + acm.FORMAT_SUPPORT, acm.ACMDRIVERDETAILS_SUPPORTF_CONVERTER);
    writeFormat(memory.readU32(at + acm.FORMAT_WAVE), memory.readU32(at + acm.FORMAT_WAVE_SIZE), format);
    writeText(at + acm.FORMAT_NAME, nameOf(format), acm.FORMAT_NAME_LENGTH, wide);
  };

  define('acmGetVersion', 0, () => ACM_VERSION);
  define('acmMetrics', 3, () => { // (object, metric, result)
    const values: Record<number, number> = {
      [acm.ACM_METRIC_COUNT_DRIVERS]: 1, [acm.ACM_METRIC_COUNT_CONVERTERS]: 1, [acm.ACM_METRIC_COUNT_LOCAL_DRIVERS]: 0, [acm.ACM_METRIC_COUNT_LOCAL_CONVERTERS]: 0,
      [acm.ACM_METRIC_MAX_SIZE_FORMAT]: acm.SIZEOF_PCMWAVEFORMAT + 2, [acm.ACM_METRIC_DRIVER_SUPPORT]: acm.ACMDRIVERDETAILS_SUPPORTF_CONVERTER, [acm.ACM_METRIC_DRIVER_PRIORITY]: 1,
    };
    if (!arg(2)) return MMSYSERR_INVALPARAM;
    memory.writeU32(arg(2), values[arg(1)] ?? 0);
    return MMSYSERR_NOERROR;
  });

  // Drivers
  define('acmDriverEnum', 3, () => (arg(0) ? emu.tailCall(arg(0), [DRIVER_ID, arg(1), acm.ACMDRIVERDETAILS_SUPPORTF_CONVERTER], () => MMSYSERR_NOERROR) : MMSYSERR_INVALPARAM));
  define('acmDriverOpen', 3, () => { // (result, driver, flags)
    if (!arg(0)) return MMSYSERR_INVALPARAM;
    if (arg(1) !== DRIVER_ID) return MMSYSERR_INVALHANDLE;
    memory.writeU32(arg(0), emu.handles.alloc('acmdriver', {}));
    return MMSYSERR_NOERROR;
  });
  define('acmDriverClose', 2, () => {
    if (!arg(0) || !isDriver(arg(0))) return MMSYSERR_INVALHANDLE;
    emu.handles.free(arg(0));
    return MMSYSERR_NOERROR;
  });
  define('acmDriverID', 3, () => { // (object, result, flags)
    if (!arg(1)) return MMSYSERR_INVALPARAM;
    memory.writeU32(arg(1), DRIVER_ID);
    return MMSYSERR_NOERROR;
  });
  defineText('acmDriverDetails', 3, wide => { // (driver, details, flags)
    const at = arg(1);
    if (arg(0) !== DRIVER_ID) return MMSYSERR_INVALHANDLE;
    if (!at) return MMSYSERR_INVALPARAM;
    for (let i = 4; i < acm.DRIVER_NAMES; i += 4) memory.writeU32(at + i, 0);
    memory.writeU32(at + acm.DRIVER_TYPE, DRIVER_CLASS);
    memory.writeU32(at + acm.DRIVER_VERSION, ACM_VERSION);
    memory.writeU32(at + acm.DRIVER_VERSION + 4, ACM_VERSION);
    memory.writeU32(at + acm.DRIVER_SUPPORT, acm.ACMDRIVERDETAILS_SUPPORTF_CONVERTER);
    memory.writeU32(at + acm.DRIVER_TAGS, 1);
    acm.DRIVER_NAME_LENGTHS.reduce((place, room, i) => { writeText(place, DRIVER_NAMES[i], room, wide); return place + room * (wide ? 2 : 1); }, at + acm.DRIVER_NAMES);
    return MMSYSERR_NOERROR;
  });
  define('acmDriverPriority', 3, () => MMSYSERR_NOTSUPPORTED);
  defineText('acmDriverAdd', 5, () => MMSYSERR_NOTSUPPORTED);
  define('acmDriverRemove', 2, () => MMSYSERR_INVALHANDLE);
  define('acmDriverMessage', 4, () => MMSYSERR_NOTSUPPORTED);

  // Formats
  defineText('acmFormatTagDetails', 3, wide => { // (driver, details, query)
    const [driver, at, flags] = [arg(0), arg(1), arg(2)], query = flags & acm.DETAILS_QUERYMASK;
    if (!isDriver(driver)) return MMSYSERR_INVALHANDLE;
    if (!at) return MMSYSERR_INVALPARAM;
    if (query > acm.TAGDETAILS_LARGESTSIZE) return MMSYSERR_INVALFLAG;
    const tag = memory.readU32(at + acm.TAG_TAG);
    if (query === acm.DETAILS_INDEX ? memory.readU32(at + acm.TAG_INDEX) !== 0 : tag !== WAVE_FORMAT_PCM && (query === acm.DETAILS_BY_VALUE || tag !== 0)) return acm.ACMERR_NOTPOSSIBLE;
    writeTag(at, wide);
    return MMSYSERR_NOERROR;
  });
  defineText('acmFormatTagEnum', 5, wide => { // (driver, details, callback, instance, flags)
    const [driver, at, callback, instance] = [0, 1, 2, 3].map(arg);
    if (!isDriver(driver)) return MMSYSERR_INVALHANDLE;
    if (!at || !callback) return MMSYSERR_INVALPARAM;
    writeTag(at, wide);
    return emu.tailCall(callback, [DRIVER_ID, at, instance, acm.ACMDRIVERDETAILS_SUPPORTF_CONVERTER], () => MMSYSERR_NOERROR);
  });
  defineText('acmFormatDetails', 3, wide => { // (driver, details, query)
    const [driver, at, flags] = [arg(0), arg(1), arg(2)], query = flags & acm.DETAILS_QUERYMASK, wave = at ? memory.readU32(at + acm.FORMAT_WAVE) : 0;
    if (!isDriver(driver)) return MMSYSERR_INVALHANDLE;
    if (!wave || memory.readU32(at + acm.FORMAT_WAVE_SIZE) < acm.SIZEOF_PCMWAVEFORMAT) return MMSYSERR_INVALPARAM;
    if (query > acm.DETAILS_BY_VALUE) return MMSYSERR_INVALFLAG;
    if (memory.readU32(at + acm.FORMAT_TAG) !== WAVE_FORMAT_PCM) return acm.ACMERR_NOTPOSSIBLE;
    const format = query === acm.DETAILS_INDEX ? STANDARD_FORMATS[memory.readU32(at + acm.FORMAT_INDEX)] : readFormat(emu, wave);
    if (!format) return query === acm.DETAILS_INDEX ? MMSYSERR_INVALPARAM : acm.ACMERR_NOTPOSSIBLE;
    if (!isPcm(format)) return acm.ACMERR_NOTPOSSIBLE;
    writeDetails(at, format, wide);
    return MMSYSERR_NOERROR;
  });
  defineText('acmFormatEnum', 5, wide => { // (driver, details, callback, instance, flags)
    const [driver, at, callback, instance, flags] = [0, 1, 2, 3, 4].map(arg), wave = at ? memory.readU32(at + acm.FORMAT_WAVE) : 0;
    if (!isDriver(driver)) return MMSYSERR_INVALHANDLE;
    if (!wave || !callback) return MMSYSERR_INVALPARAM;
    const [tag, channels, rate, bits] = [memory.readU16(wave), memory.readU16(wave + 2), memory.readU32(wave + 4), memory.readU16(wave + 14)];
    const wanted = STANDARD_FORMATS.filter(format => !(flags & acm.ACM_FORMATENUMF_WFORMATTAG && tag !== format.tag) && !(flags & acm.ACM_FORMATENUMF_NCHANNELS && channels !== format.channels)
      && !(flags & acm.ACM_FORMATENUMF_NSAMPLESPERSEC && rate !== format.rate) && !(flags & acm.ACM_FORMATENUMF_WBITSPERSAMPLE && bits !== format.bits));
    const tell = (i: number): number | undefined => {
      if (i >= wanted.length) return MMSYSERR_NOERROR;
      memory.writeU32(at + acm.FORMAT_INDEX, STANDARD_FORMATS.indexOf(wanted[i]));
      writeDetails(at, wanted[i], wide);
      return emu.tailCall(callback, [DRIVER_ID, at, instance, acm.ACMDRIVERDETAILS_SUPPORTF_CONVERTER], goOn => (goOn ? tell(i + 1) : MMSYSERR_NOERROR));
    };
    return tell(0);
  });
  define('acmFormatSuggest', 5, () => { // (driver, source, target, target size, flags)
    const [driver, source, target, size, flags] = [0, 1, 2, 3, 4].map(arg);
    if (!isDriver(driver)) return MMSYSERR_INVALHANDLE;
    if (!source || !target || size < acm.SIZEOF_PCMWAVEFORMAT) return MMSYSERR_INVALPARAM;
    const from = readFormat(emu, source);
    if (!isPcm(from) || (flags & acm.ACM_FORMATENUMF_WFORMATTAG && memory.readU16(target) !== WAVE_FORMAT_PCM)) return acm.ACMERR_NOTPOSSIBLE;
    const to = pcm(flags & acm.ACM_FORMATENUMF_NSAMPLESPERSEC ? memory.readU32(target + 4) : from.rate,
      flags & acm.ACM_FORMATENUMF_WBITSPERSAMPLE ? memory.readU16(target + 14) : from.bits === 8 ? 16 : 8,
      flags & acm.ACM_FORMATENUMF_NCHANNELS ? memory.readU16(target + 2) : from.channels);
    if (!isPcm(to) || !to.rate || !to.channels) return acm.ACMERR_NOTPOSSIBLE;
    writeFormat(target, size, to);
    return MMSYSERR_NOERROR;
  });
  defineText('acmFormatChoose', 1, () => acm.ACMERR_CANCELED);

  // There are no filters
  defineText('acmFilterTagDetails', 3, () => acm.ACMERR_NOTPOSSIBLE);
  defineText('acmFilterDetails', 3, () => acm.ACMERR_NOTPOSSIBLE);
  defineText('acmFilterTagEnum', 5, () => MMSYSERR_NOERROR);
  defineText('acmFilterEnum', 5, () => MMSYSERR_NOERROR);
  defineText('acmFilterChoose', 1, () => acm.ACMERR_CANCELED);

  // Streams
  const defineStream = (name: string, args: number, handler: (stream: Conversion, handle: number) => number) => define(name, args, () => {
    const handle = arg(0), stream = emu.handles.getType(handle) === 'acmstream' ? emu.handles.get<Conversion>(handle) : null;
    return stream ? handler(stream, handle) : MMSYSERR_INVALHANDLE;
  });
  define('acmStreamOpen', 8, () => { // (result, driver, source, target, filter, callback, instance, flags)
    const [result, driver, source, target, filter, , , flags] = [0, 1, 2, 3, 4, 5, 6, 7].map(arg);
    if (!isDriver(driver)) return MMSYSERR_INVALHANDLE;
    if (!source || !target || (!result && !(flags & acm.ACM_STREAMOPENF_QUERY))) return MMSYSERR_INVALPARAM;
    const from = readFormat(emu, source), to = readFormat(emu, target);
    if (filter || flags & acm.ACM_STREAMOPENF_ASYNC || !isPcm(from) || !isPcm(to)) return acm.ACMERR_NOTPOSSIBLE;
    if (!(flags & acm.ACM_STREAMOPENF_QUERY)) memory.writeU32(result, emu.handles.alloc('acmstream', { from, to } satisfies Conversion));
    return MMSYSERR_NOERROR;
  });
  defineStream('acmStreamClose', 2, (_, handle) => { emu.handles.free(handle); return MMSYSERR_NOERROR; });
  defineStream('acmStreamReset', 2, () => MMSYSERR_NOERROR);
  defineStream('acmStreamMessage', 4, () => MMSYSERR_NOTSUPPORTED);
  defineStream('acmStreamSize', 4, ({ from, to }) => { // (stream, bytes, result, flags)
    const [, bytes, result, flags] = [0, 1, 2, 3].map(arg), [known, wanted] = flags & acm.ACM_STREAMSIZEF_DESTINATION ? [to, from] : [from, to];
    if (!result) return MMSYSERR_INVALPARAM;
    const frames = Math.floor(bytes / known.frameBytes) * wanted.rate / known.rate;
    memory.writeU32(result, (wanted === to ? Math.ceil(frames) : Math.floor(frames)) * wanted.frameBytes);
    return frames ? MMSYSERR_NOERROR : acm.ACMERR_NOTPOSSIBLE;
  });
  const setPrepared = (prepared: boolean) => () => { // (stream, header, flags)
    const header = arg(1), status = header ? memory.readU32(header + acm.STREAM_STATUS) : 0;
    if (!header) return MMSYSERR_INVALPARAM;
    if (!prepared && !(status & acm.STREAM_PREPARED)) return acm.ACMERR_UNPREPARED;
    memory.writeU32(header + acm.STREAM_STATUS, prepared ? status & ~acm.STREAM_DONE | acm.STREAM_PREPARED : status & ~acm.STREAM_PREPARED);
    return MMSYSERR_NOERROR;
  };
  defineStream('acmStreamPrepareHeader', 3, setPrepared(true));
  defineStream('acmStreamUnprepareHeader', 3, setPrepared(false));
  defineStream('acmStreamConvert', 3, conversion => { // (stream, header, flags)
    const header = arg(1), field = (offset: number) => memory.readU32(header + offset), { from, to } = conversion;
    if (!header) return MMSYSERR_INVALPARAM;
    if (!(field(acm.STREAM_STATUS) & acm.STREAM_PREPARED)) return acm.ACMERR_UNPREPARED;
    const room = field(acm.STREAM_TARGET_LENGTH), fitting = Math.floor(Math.floor(room / to.frameBytes) * from.rate / to.rate);
    const used = Math.min(Math.floor(field(acm.STREAM_SOURCE_LENGTH) / from.frameBytes), fitting) * from.frameBytes;
    const result = convert(memory.slice(field(acm.STREAM_SOURCE), used), conversion, room);
    memory.copyFrom(field(acm.STREAM_TARGET), result);
    memory.writeU32(header + acm.STREAM_SOURCE_USED, used);
    memory.writeU32(header + acm.STREAM_TARGET_USED, result.length);
    memory.writeU32(header + acm.STREAM_STATUS, field(acm.STREAM_STATUS) | acm.STREAM_DONE);
    return MMSYSERR_NOERROR;
  });
}
