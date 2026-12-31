import { readPublicFile } from '../emu/public-files';
import { nameOf, type SoundKey } from './sounds';
import type { SoundRequest } from './sound-worker';
import { RATE, type Wave } from './waves';

export interface Sound {
  buffer: AudioBuffer;
  hz: number;
  loop: boolean;
  loopStart: number;
}

const WORKERS = Math.min(4, Math.max(1, (navigator.hardwareConcurrency ?? 4) >> 1));
/** Bytes of sounds that are kept; when there are more, those go that have not been played for the longest time */
const MOST_BYTES = 256 << 20;
const BYTES_PER_SAMPLE = 4;
const bytesOf = ({ buffer }: Sound): number => buffer.length * buffer.numberOfChannels * BYTES_PER_SAMPLE;

type Answer = { id: string; wave: Wave | null };

/** Computes sounds in the background and keeps them */
export class SoundStore {
  private readonly ready = new Map<string, Sound | null>();
  private readonly pending = new Map<string, { promise: Promise<Sound | null>; done: (sound: Sound | null) => void }>();
  /** What still has to be computed, in the order in which it is played */
  private queue: { id: string; key: SoundKey }[] = [];
  private readonly idle: Worker[] = [];
  private bytes = 0;

  constructor() {
    readPublicFile('midi/instruments.json').then(file => {
      const measurements = new TextDecoder().decode(file);
      for (let i = 0; i < WORKERS; i++) {
        const worker = new Worker(new URL('./sound-worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }: MessageEvent<Answer>) => { this.finish(data); this.idle.push(worker); this.assign(); };
        worker.postMessage({ measurements } satisfies SoundRequest);
        this.idle.push(worker);
      }
      this.assign();
    }).catch(error => console.warn('[MIDI] No instruments:', error));
  }

  /** The sound, when it is already there; undefined when it is not, and null when there is none */
  find(key: SoundKey): Sound | null | undefined {
    const id = nameOf(key), sound = this.ready.get(id);
    // The last one in the map is the one that was used last
    if (sound) { this.ready.delete(id); this.ready.set(id, sound); }
    return sound;
  }

  /** `urgent`: before all others */
  request(key: SoundKey, urgent = false): Promise<Sound | null> {
    const id = nameOf(key), found = this.find(key);
    if (found !== undefined) return Promise.resolve(found);
    const waiting = this.pending.get(id);
    if (waiting) {
      if (urgent) this.queue.sort((a, b) => Number(b.id === id) - Number(a.id === id));
      return waiting.promise;
    }
    let done: (sound: Sound | null) => void = () => {};
    const promise = new Promise<Sound | null>(resolve => { done = resolve; });
    this.pending.set(id, { promise, done });
    if (urgent) this.queue.unshift({ id, key }); else this.queue.push({ id, key });
    this.assign();
    return promise;
  }

  /** Forget what has been asked for but not begun, as when another song starts */
  cancel(): void {
    for (const { id } of this.queue) { this.pending.get(id)?.done(null); this.pending.delete(id); }
    this.queue = [];
  }

  private assign(): void {
    while (this.queue.length && this.idle.length) this.idle.pop()!.postMessage(this.queue.shift()! satisfies SoundRequest);
  }

  private finish({ id, wave }: Answer): void {
    let sound: Sound | null = null;
    if (wave) {
      const { data, right, hz, loop, loopStart = 0 } = wave, buffer = new AudioBuffer({ length: data.length, numberOfChannels: right ? 2 : 1, sampleRate: RATE });
      buffer.getChannelData(0).set(data);
      if (right) buffer.getChannelData(1).set(right);
      sound = { buffer, hz, loop, loopStart };
      this.bytes += bytesOf(sound);
    }
    this.ready.set(id, sound);
    for (const [name, old] of this.ready) {
      if (this.bytes <= MOST_BYTES) break;
      if (!old || old === sound) continue;
      this.bytes -= bytesOf(old);
      this.ready.delete(name);
    }
    this.pending.get(id)?.done(sound);
    this.pending.delete(id);
  }
}
