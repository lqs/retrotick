import type { Emulator } from '../../emulator';
import { AudioPlayer, canDecodeAudio } from './audio';
import { createVideoDecoder, parseAvi, type VideoDecoder, type VideoTrack } from './avi';

/** An open film with the clock it runs on */
export class Movie {
  running = false;
  private startedAt = 0;   // performance.now() at time 0 of the film, while it runs
  private stoppedAt = 0;   // time of the film while it stands still
  private nextFrame = 0;   // first one that no sample got yet
  private decoded = -1;
  private player: AudioPlayer | null = null;

  private constructor(readonly video: VideoTrack | null, private readonly decoder: VideoDecoder | null) {}

  /** Null when nothing in the file can be shown or played */
  static open(emu: Emulator, file: ArrayBuffer, withSound: boolean): Movie | null {
    const avi = parseAvi(file);
    const decoder = avi?.video ? createVideoDecoder(avi.video) : null;
    const audio = avi?.audio && canDecodeAudio(avi.audio) ? avi.audio : null;
    if (!avi || (!decoder && !audio)) return null;
    const movie = new Movie(decoder ? avi.video : null, decoder);
    if (audio && withSound && emu.audioContext) movie.player = new AudioPlayer(emu.audioContext, audio);
    return movie;
  }

  get frameMs(): number { return this.video?.frameMs ?? 0; }
  get durationMs(): number { return (this.video?.frames.length ?? 0) * this.frameMs; }
  get timeMs(): number { return this.running ? performance.now() - this.startedAt : this.stoppedAt; }
  get pixels(): Uint32Array | null { return this.decoder?.pixels ?? null; }

  run(): void {
    if (this.running) return;
    this.startedAt = performance.now() - this.stoppedAt;
    this.running = true;
    this.player?.play(this.stoppedAt / 1000);
  }

  stop(): void {
    if (!this.running) return;
    this.stoppedAt = this.timeMs;
    this.running = false;
    this.player?.stop();
  }

  seek(ms: number): void {
    const { running } = this;
    this.stop();
    this.stoppedAt = Math.max(0, Math.min(ms, this.durationMs));
    this.nextFrame = this.frameMs ? Math.floor(this.stoppedAt / this.frameMs) : 0;
    if (running) this.run();
  }

  /** The frame to show next and the time until it is due; null at the end. Late frames are left out */
  takeFrame(): { frame: number; delay: number } | null {
    if (!this.video) return null;
    const frame = Math.max(this.nextFrame, Math.floor(this.timeMs / this.frameMs));
    if (frame >= this.video.frames.length) return null;
    this.nextFrame = frame + 1;
    return { frame, delay: Math.max(0, frame * this.frameMs - this.timeMs) };
  }

  decode(frame: number): void {
    if (!this.video || !this.decoder || frame === this.decoded) return;
    if (this.decoder.independent) this.decoded = frame - 1;
    else if (frame < this.decoded) this.decoded = -1;
    while (this.decoded < frame) this.decoder.decode(this.video.frames[++this.decoded]);
  }
}
