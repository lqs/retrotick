import { CinepakDecoder } from './cinepak';
import { RunLengthDecoder } from './run-length';
import { Video1Decoder } from './video1';
import { UncompressedDecoder } from './uncompressed';

const fourCC = (text: string): number =>
  (text.charCodeAt(0) | (text.charCodeAt(1) << 8) | (text.charCodeAt(2) << 16) | (text.charCodeAt(3) << 24)) >>> 0;

const RIFF = fourCC('RIFF'), LIST = fourCC('LIST'), AVI = fourCC('AVI '), MOVI = fourCC('movi'), REC = fourCC('rec ');
const STRH = fourCC('strh'), STRF = fourCC('strf'), HDRL = fourCC('hdrl'), STRL = fourCC('strl');
const VIDS = fourCC('vids'), AUDS = fourCC('auds'), CVID = fourCC('cvid');
const MSVC = fourCC('msvc'), CRAM = fourCC('cram'), WHAM = fourCC('wham'), WAVE = fourCC('WAVE'), FMT = fourCC('fmt '), DATA = fourCC('data');
const BI_RGB = 0, BI_RLE8 = 1, BI_RLE4 = 2;
/** Second half of the id of a chunk that changes the palette */
const PALETTE_CHUNK = 'pc';
const CHUNK_HEADER = 8;
const STREAM_HEADER = { type: 0, scale: 20, rate: 24 };
const BITMAP_HEADER = { size: 0, width: 4, height: 8, bits: 14, compression: 16, colors: 32 };
const WAVE_FORMAT = { tag: 0, channels: 2, sampleRate: 4, blockAlign: 12, bits: 14, extraSize: 16, extra: 18 };

export interface AudioTrack {
  tag: number; channels: number; sampleRate: number; blockAlign: number; bits: number;
  /** What follows the size field of WAVEFORMATEX */
  extra: Uint8Array;
  chunks: Uint8Array[];
}

export interface VideoTrack {
  width: number; height: number; frameMs: number; frames: Uint8Array[];
  compression: number; bits: number; topDown: boolean; colors: Uint8Array;
}

export interface Avi { video: VideoTrack | null; audio: AudioTrack | null }

/** Decodes one picture after the other into `pixels`, RGBA in canvas byte order */
export interface VideoDecoder {
  readonly pixels: Uint32Array;
  /** Whether each picture shows without the ones before it */
  readonly independent: boolean;
  decode(data: Uint8Array): void;
}

function readWaveFormat(view: DataView<ArrayBuffer>, at: number, size: number): AudioTrack | null {
  if (size < WAVE_FORMAT.extraSize) return null;
  return {
    tag: view.getUint16(at + WAVE_FORMAT.tag, true), channels: view.getUint16(at + WAVE_FORMAT.channels, true),
    sampleRate: view.getUint32(at + WAVE_FORMAT.sampleRate, true), blockAlign: view.getUint16(at + WAVE_FORMAT.blockAlign, true),
    bits: view.getUint16(at + WAVE_FORMAT.bits, true), chunks: [],
    extra: size > WAVE_FORMAT.extra ? new Uint8Array(view.buffer, at + WAVE_FORMAT.extra, size - WAVE_FORMAT.extra) : new Uint8Array(0),
  };
}

/** The sound of a wave file */
export function parseWave(file: ArrayBuffer): AudioTrack | null {
  const view = new DataView(file);
  if (view.byteLength < 12 || view.getUint32(0, true) !== RIFF || view.getUint32(8, true) !== WAVE) return null;
  let track: AudioTrack | null = null;
  for (let at = 12; at + CHUNK_HEADER <= view.byteLength;) {
    const id = view.getUint32(at, true), body = at + CHUNK_HEADER, size = Math.min(view.getUint32(at + 4, true), view.byteLength - body);
    if (id === FMT) track = readWaveFormat(view, body, size);
    else if (id === DATA) track?.chunks.push(new Uint8Array(file, body, size));
    at = body + size + (size & 1);
  }
  return track?.chunks.length && track.channels && track.sampleRate && track.blockAlign ? track : null;
}

export function parseAvi(file: ArrayBuffer): Avi | null {
  const view = new DataView(file);
  if (view.byteLength < 12 || view.getUint32(0, true) !== RIFF || view.getUint32(8, true) !== AVI) return null;
  const tracks: (VideoTrack | AudioTrack | null)[] = [];
  let type = 0, frameMs = 0;

  const readFormat = (at: number, size: number): VideoTrack | AudioTrack | null => {
    const bytes = (from: number, to: number): Uint8Array => new Uint8Array(file, at + from, Math.max(0, Math.min(to, size) - from));
    if (type === VIDS && size >= 40) {
      const height = view.getInt32(at + BITMAP_HEADER.height, true);
      return {
        width: view.getInt32(at + BITMAP_HEADER.width, true), height: Math.abs(height), topDown: height < 0, frameMs, frames: [],
        compression: view.getUint32(at + BITMAP_HEADER.compression, true), bits: view.getUint16(at + BITMAP_HEADER.bits, true),
        colors: bytes(view.getUint32(at + BITMAP_HEADER.size, true), size),
      };
    }
    return type === AUDS ? readWaveFormat(view, at, size) : null;
  };

  /** Data chunks are named after their stream: "01wb" belongs to the second one */
  const addData = (at: number, size: number): void => {
    const number = (view.getUint8(at) - 0x30) * 10 + view.getUint8(at + 1) - 0x30;
    const track = tracks[number];
    if (!track || String.fromCharCode(view.getUint8(at + 2), view.getUint8(at + 3)) === PALETTE_CHUNK) return;
    const data = new Uint8Array(file, at + CHUNK_HEADER, size);
    if ('frames' in track) track.frames.push(data); else track.chunks.push(data);
  };

  const walk = (from: number, end: number, inData: boolean): void => {
    for (let at = from; at + CHUNK_HEADER <= end;) {
      const id = view.getUint32(at, true), body = at + CHUNK_HEADER;
      const size = Math.min(view.getUint32(at + 4, true), end - body);
      if (id === LIST && size >= 4) {
        const list = view.getUint32(body, true);
        if (list === HDRL || list === STRL || list === MOVI || list === REC) walk(body + 4, body + size, list === MOVI || list === REC);
      } else if (inData) {
        addData(at, size);
      } else if (id === STRH) {
        type = view.getUint32(body + STREAM_HEADER.type, true);
        const rate = view.getUint32(body + STREAM_HEADER.rate, true);
        frameMs = rate ? (view.getUint32(body + STREAM_HEADER.scale, true) * 1000) / rate : 0;
      } else if (id === STRF) {
        tracks.push(readFormat(body, size));
      }
      at = body + size + (size & 1);
    }
  };
  walk(12, view.byteLength, false);

  const video = tracks.find((t): t is VideoTrack => !!t && 'frames' in t && t.width > 0 && t.height > 0 && t.frameMs > 0);
  const audio = tracks.find((t): t is AudioTrack => !!t && 'chunks' in t && t.channels > 0 && t.sampleRate > 0 && t.blockAlign > 0);
  return { video: video ?? null, audio: audio ?? null };
}

/** Null when there is no decoder for the compression */
export function createVideoDecoder(track: VideoTrack): VideoDecoder | null {
  // The case of the letters differs between programs
  const compression = (track.compression | 0x20202020) >>> 0;
  if (compression === CVID) return new CinepakDecoder(track.width, track.height);
  if (compression === MSVC || compression === CRAM || compression === WHAM) return new Video1Decoder(track);
  if ((track.compression === BI_RLE8 && track.bits === 8) || (track.compression === BI_RLE4 && track.bits === 4)) return new RunLengthDecoder(track);
  if (track.compression === BI_RGB && [8, 16, 24, 32].includes(track.bits)) return new UncompressedDecoder(track);
  return null;
}
