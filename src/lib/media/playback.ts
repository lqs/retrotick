import { Movie } from '../emu/win32/amstream/movie';
import { MidiPlayer } from '../midi/player';
import { parseMidiFile, type Song } from '../midi/smf';
import { borrowSynth } from '../midi/synth';

/** An open media file */
export interface Playback {
  readonly durationMs: number;
  readonly timeMs: number;
  readonly playing: boolean;
  /** Size of the picture; null when there is only sound */
  readonly size: { width: number; height: number } | null;
  /** What shows the picture */
  readonly view: HTMLCanvasElement | HTMLVideoElement | null;
  play(): void;
  pause(): void;
  seek(ms: number): void;
  /** 0 to 1 */
  setVolume(volume: number): void;
  /** Bring the picture up to date */
  refresh(): void;
  close(): void;
}

/** Ears hear differences in level, not in amplitude */
const gainOf = (volume: number): number => volume ** 2;

function openSong(context: AudioContext, song: Song): Playback {
  const { synth, volume, giveBack } = borrowSynth(context);
  const player = new MidiPlayer(song, synth, () => true), { durationMs } = song;
  const play = (): void => player.play(durationMs, () => player.seek(durationMs));
  return {
    durationMs, size: null, view: null,
    get timeMs() { return player.positionMs; },
    get playing() { return player.playing; },
    play,
    pause: () => player.stop(),
    seek(ms) { const { playing } = player; player.seek(ms); if (playing) play(); },
    setVolume(value) { volume.value = gainOf(value); },
    refresh() {},
    close() { player.stop(); giveBack(); },
  };
}

function openMovie(movie: Movie): Playback {
  const { video, durationMs } = movie;
  const size = video && { width: video.width, height: video.height };
  const view = size && Object.assign(document.createElement('canvas'), size), context = view?.getContext('2d');
  let shown = -1;
  return {
    durationMs, size, view,
    get timeMs() { return Math.min(movie.timeMs, durationMs); },
    get playing() { return movie.running; },
    play: () => movie.run(),
    pause: () => movie.stop(),
    seek: ms => movie.seek(ms),
    setVolume(value) { movie.volume = gainOf(value); },
    refresh() {
      if (movie.running && movie.timeMs >= durationMs) { movie.stop(); movie.seek(durationMs); }
      if (!video || !context) return;
      const frame = Math.min(Math.floor(movie.timeMs / movie.frameMs), video.frames.length - 1);
      if (frame === shown) return;
      movie.decode(shown = frame);
      const { pixels } = movie;
      if (pixels) context.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer, pixels.byteOffset, pixels.byteLength), video.width, video.height), 0, 0);
    },
    close: () => movie.stop(),
  };
}

/** What the browser itself can play; null when it can't */
async function openElement(file: ArrayBuffer): Promise<Playback | null> {
  const element = document.createElement('video'), url = URL.createObjectURL(new Blob([file]));
  element.playsInline = true;
  const close = (): void => { element.pause(); element.removeAttribute('src'); element.load(); URL.revokeObjectURL(url); };
  const ready = await new Promise<boolean>(done => {
    element.onloadedmetadata = () => done(true);
    element.onerror = () => done(false);
    element.src = url;
  });
  if (!ready) { URL.revokeObjectURL(url); return null; }
  const { videoWidth: width, videoHeight: height } = element;
  return {
    size: width && height ? { width, height } : null,
    view: width && height ? element : null,
    get durationMs() { return Number.isFinite(element.duration) ? element.duration * 1000 : 0; },
    get timeMs() { return element.currentTime * 1000; },
    get playing() { return !element.paused && !element.ended; },
    play() { element.play().catch((error: unknown) => console.warn('[MEDIA]', error)); },
    pause: () => element.pause(),
    seek(ms) { element.currentTime = ms / 1000; },
    setVolume(value) { element.volume = gainOf(value); },
    refresh() {},
    close,
  };
}

/** Null when the file can't be played */
export async function openMedia(context: AudioContext, file: ArrayBuffer): Promise<Playback | null> {
  try {
    const song = parseMidiFile(new Uint8Array(file));
    if (song) return openSong(context, song);
    const movie = Movie.open({ audioContext: context }, file, true);
    if (movie) return openMovie(movie);
  } catch (error) {
    console.warn('[MEDIA]', error); // a damaged file; perhaps the browser makes something of it
  }
  return openElement(file);
}
