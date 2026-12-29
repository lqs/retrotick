/** A message of a MIDI file with the time from the start of the piece */
export interface MidiEvent { ms: number; data: number[] }

export interface Song {
  events: MidiEvent[];
  durationMs: number;
  /** Ticks of a quarter note; 0 when the file counts in fractions of a second */
  ticksPerQuarter: number;
  tempos: { tick: number; ms: number; msPerTick: number }[];
}

const META = 0xFF, SYSEX = 0xF0, SYSEX_CONTINUED = 0xF7;
const META_END_OF_TRACK = 0x2F, META_TEMPO = 0x51;
const DEFAULT_TEMPO_US = 500000; // microseconds per quarter note
/** Data bytes of the channel messages 8x to Ex */
const DATA_BYTES = [2, 2, 2, 2, 1, 1, 2];

interface TrackEvent { tick: number; data: number[]; tempo?: number }

function readTrack(bytes: Uint8Array, at: number, end: number, events: TrackEvent[]): number {
  let tick = 0, running = 0;
  const readLength = (): number => {
    let value = 0, byte: number;
    do { byte = bytes[at++]; value = (value << 7) | (byte & 0x7F); } while (byte & 0x80 && at < end);
    return value;
  };
  while (at < end) {
    tick += readLength();
    let status = bytes[at];
    if (status & 0x80) at++; else status = running;
    if (status === META) {
      const type = bytes[at++], length = readLength();
      if (type === META_END_OF_TRACK) break;
      if (type === META_TEMPO) events.push({ tick, data: [], tempo: (bytes[at] << 16) | (bytes[at + 1] << 8) | bytes[at + 2] });
      at += length;
    } else if (status === SYSEX || status === SYSEX_CONTINUED) {
      const length = readLength();
      if (status === SYSEX) events.push({ tick, data: [SYSEX, ...bytes.subarray(at, Math.min(end, at + length))] });
      at += length;
    } else if (status >= 0x80 && status < SYSEX) {
      const length = DATA_BYTES[(status >> 4) - 8];
      if (at + length > end) break;
      events.push({ tick, data: [status, ...bytes.subarray(at, at + length)] });
      at += length;
      running = status;
    } else break; // not a MIDI file from here on
  }
  return tick;
}

/** Read a standard MIDI file, or one inside a RIFF file (.rmi); null when it is neither */
export function parseMidiFile(bytes: Uint8Array): Song | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));
  let at = tag(0) === 'RIFF' && tag(8) === 'RMID' ? 20 : 0;
  if (tag(at) !== 'MThd' || at + 14 > bytes.length) return null;
  const division = view.getInt16(at + 12);
  at += 8 + view.getUint32(at + 4);

  const events: TrackEvent[] = [];
  let lastTick = 0;
  while (at + 8 <= bytes.length) {
    const start = at + 8, end = Math.min(bytes.length, start + view.getUint32(at + 4));
    if (tag(at) === 'MTrk') lastTick = Math.max(lastTick, readTrack(bytes, start, end, events));
    at = end;
  }
  events.sort((a, b) => a.tick - b.tick);

  // A negative division holds the frames per second and the ticks of a frame
  const ticksPerQuarter = division > 0 ? division : 0;
  const msPerTick = (tempo: number): number =>
    (ticksPerQuarter ? tempo / 1000 / ticksPerQuarter : 1000 / (-(division >> 8) * ((division & 0xFF) || 1)));
  const song: Song = { events: [], durationMs: 0, ticksPerQuarter, tempos: [{ tick: 0, ms: 0, msPerTick: msPerTick(DEFAULT_TEMPO_US) }] };
  for (const { tick, data, tempo } of events) {
    const ms = tickToMs(song, tick);
    if (tempo === undefined) song.events.push({ ms, data });
    else song.tempos.push({ tick, ms, msPerTick: msPerTick(tempo) });
  }
  song.durationMs = tickToMs(song, lastTick);
  return song;
}

/** The tempo that holds at a tick or a time */
const tempoAt = ({ tempos }: Song, unit: 'tick' | 'ms', value: number): Song['tempos'][number] =>
  tempos.reduce((found, tempo) => (tempo[unit] <= value ? tempo : found));

export function tickToMs(song: Song, tick: number): number {
  const from = tempoAt(song, 'tick', tick);
  return from.ms + (tick - from.tick) * from.msPerTick;
}

export function msToTick(song: Song, ms: number): number {
  const from = tempoAt(song, 'ms', ms);
  return from.tick + (ms - from.ms) / (from.msPerTick || 1);
}
