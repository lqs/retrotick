import type { Emulator } from '../../emulator';
import { Movie } from '../amstream/movie';
import { CW_USEDEFAULT, WS_CHILD, WS_OVERLAPPEDWINDOW, WS_POPUP, WS_VISIBLE } from '../types';
import { clientInset } from '../user32/_helpers';
import { destroyWindow } from '../user32/destroy-window';
import type { WindowInfo } from '../user32/types';
import * as mci from './constants';
import type { MciDevice } from './device';

interface Box { x: number; y: number; width: number; height: number }

const SW_SHOW = 5, FULL_VOLUME = 1000, NORMAL_SPEED = 1000, SIZEOF_RECT = 16;
const COMMON_CAPS = {
  [mci.MCI_GETDEVCAPS_CAN_RECORD]: 0, [mci.MCI_GETDEVCAPS_HAS_AUDIO]: 1, [mci.MCI_GETDEVCAPS_USES_FILES]: 1, [mci.MCI_GETDEVCAPS_COMPOUND_DEVICE]: 1,
  [mci.MCI_GETDEVCAPS_CAN_EJECT]: 0, [mci.MCI_GETDEVCAPS_CAN_PLAY]: 1, [mci.MCI_GETDEVCAPS_CAN_SAVE]: 0,
};

/** Plays wave files */
export class WaveDevice implements MciDevice {
  readonly type: number = mci.MCI_DEVTYPE_WAVEFORM_AUDIO;
  readonly product: string = 'Wave audio';
  readonly caps: Record<number, number> = { ...COMMON_CAPS, [mci.MCI_GETDEVCAPS_HAS_VIDEO]: 0, [mci.MCI_GETDEVCAPS_DEVICE_TYPE]: mci.MCI_DEVTYPE_WAVEFORM_AUDIO };
  protected timeFormat: number = mci.MCI_FORMAT_MILLISECONDS;
  protected formats: number[] = [mci.MCI_FORMAT_MILLISECONDS, mci.MCI_FORMAT_BYTES, mci.MCI_FORMAT_SAMPLES];
  private endMs = Infinity;
  private paused = false;
  private sound = true;
  private volume = FULL_VOLUME;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(protected readonly emu: Emulator, protected readonly movie: Movie) {}

  play(from: number | null, to: number | null, onEnd: () => void, flags: number): number {
    const { movie } = this, { durationMs } = movie, start = from === null ? null : this.toMs(from), end = to === null ? durationMs : this.toMs(to);
    if (flags & mci.MCI_DGV_PLAY_REVERSE && movie.video) return mci.MCIERR_UNSUPPORTED_FUNCTION;
    if ((start ?? 0) > Math.ceil(durationMs) || end > Math.ceil(durationMs) || (start ?? 0) > end) return mci.MCIERR_OUTOFRANGE;
    this.clearTimer();
    if (to !== null || !this.paused) this.endMs = Math.min(end, durationMs);
    if (start !== null) movie.seek(start);
    else if (movie.timeMs >= this.endMs) movie.seek(0);
    this.paused = false;
    movie.run();
    this.goOn(movie.video && flags & mci.MCI_DGV_PLAY_REPEAT ? () => { movie.seek(0); return true; } : () => { onEnd(); return false; });
    return 0;
  }

  /** Waits for the next picture or the end; `atEnd` tells whether to play on */
  private goOn(atEnd: () => boolean): void {
    const { movie } = this, next = movie.takeFrame();
    const isLast = !next || next.frame * movie.frameMs >= this.endMs;
    this.timer = setTimeout(() => {
      if (this.emu.halted) { movie.stop(); return; }
      if (!isLast) { this.show(next.frame); this.goOn(atEnd); return; }
      this.clearTimer();
      movie.stop();
      movie.seek(this.endMs);
      if (!atEnd()) return;
      movie.run();
      this.goOn(atEnd);
    }, isLast ? Math.max(0, this.endMs - movie.timeMs) : next.delay);
  }
  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  protected show(_frame: number): void {}

  pause(): void {
    this.paused ||= this.movie.running;
    this.clearTimer();
    this.movie.stop();
  }
  stop(): void {
    this.pause();
    this.paused = false;
  }
  close(): void { this.stop(); }

  seek(flags: number, to: number): number {
    const { durationMs } = this.movie;
    if (!(flags & (mci.MCI_SEEK_TO_START | mci.MCI_SEEK_TO_END | mci.MCI_TO))) return mci.MCIERR_MISSING_PARAMETER;
    const ms = flags & mci.MCI_SEEK_TO_START ? 0 : flags & mci.MCI_SEEK_TO_END ? durationMs : this.toMs(to);
    if (ms > Math.ceil(durationMs)) return mci.MCIERR_OUTOFRANGE;
    this.stop();
    this.movie.seek(ms);
    this.show(this.frameAt(ms));
    return 0;
  }
  protected frameAt(ms: number): number {
    const { frameMs, video } = this.movie;
    return video ? Math.max(0, Math.min(video.frames.length - 1, Math.floor(ms / frameMs + 1e-6))) : 0;
  }

  enable(sound: boolean, on: boolean): void { if (sound) { this.sound = on; this.setVolume(this.volume); } }
  protected setVolume(volume: number): void {
    this.volume = volume;
    this.movie.volume = this.sound ? volume / FULL_VOLUME : 0;
  }

  setTimeFormat(format: number): number {
    if (!this.formats.includes(format)) return mci.MCIERR_BAD_TIME_FORMAT;
    this.timeFormat = format;
    return 0;
  }
  /** How many units of the time format a second has */
  private get rate(): number {
    const { audio, frameMs, durationMs } = this.movie, samples = audio ? audio.sampleRate : 0;
    if (this.timeFormat === mci.MCI_FORMAT_FRAMES) return 1000 / frameMs;
    if (this.timeFormat === mci.MCI_FORMAT_SAMPLES) return samples;
    if (this.timeFormat !== mci.MCI_FORMAT_BYTES || !audio) return 1000;
    return (audio.chunks.reduce((sum, { length }) => sum + length, 0) * 1000) / durationMs;
  }
  protected toMs(value: number): number { return (value * 1000) / this.rate; }
  protected fromMs(ms: number): number { return Math.floor((ms * this.rate) / 1000 + 1e-6); }

  status(item: number, start: boolean): number | undefined {
    const { movie } = this;
    switch (item) {
      case mci.MCI_STATUS_LENGTH: return this.fromMs(movie.durationMs);
      case mci.MCI_STATUS_POSITION: return start ? 0 : this.fromMs(Math.min(movie.timeMs, movie.durationMs));
      case mci.MCI_STATUS_NUMBER_OF_TRACKS: case mci.MCI_STATUS_CURRENT_TRACK: return 1;
      case mci.MCI_STATUS_MODE: return movie.running ? mci.MCI_MODE_PLAY : this.paused ? mci.MCI_MODE_PAUSE : mci.MCI_MODE_STOP;
      case mci.MCI_STATUS_MEDIA_PRESENT: case mci.MCI_STATUS_READY: return 1;
      case mci.MCI_STATUS_TIME_FORMAT: return this.timeFormat;
      default: return this.ownStatus(item);
    }
  }
  protected ownStatus(item: number): number | undefined {
    const { audio, durationMs } = this.movie;
    if (!audio || this.type !== mci.MCI_DEVTYPE_WAVEFORM_AUDIO) return undefined;
    switch (item) {
      case mci.MCI_WAVE_STATUS_FORMATTAG: return audio.tag;
      case mci.MCI_WAVE_STATUS_CHANNELS: return audio.channels;
      case mci.MCI_WAVE_STATUS_SAMPLESPERSEC: return audio.sampleRate;
      case mci.MCI_WAVE_STATUS_AVGBYTESPERSEC:
        return Math.round((audio.chunks.reduce((sum, { length }) => sum + length, 0) * 1000) / (durationMs || 1));
      case mci.MCI_WAVE_STATUS_BLOCKALIGN: return audio.blockAlign;
      case mci.MCI_WAVE_STATUS_BITSPERSAMPLE: return audio.bits;
      default: return undefined;
    }
  }
  protected get isLoud(): boolean { return this.sound; }
  protected get loudness(): number { return this.volume; }

  command(command: number, _flags: number, _params: number, _wide: boolean): number | undefined {
    return command === mci.MCI_CUE ? 0 : undefined;
  }
}

/** Plays films in a window of its own or of the program */
export class VideoDevice extends WaveDevice {
  override readonly type: number = mci.MCI_DEVTYPE_DIGITAL_VIDEO;
  override readonly product: string = 'Video for Windows';
  override readonly caps: Record<number, number> = {
    ...COMMON_CAPS, [mci.MCI_GETDEVCAPS_HAS_VIDEO]: 1, [mci.MCI_GETDEVCAPS_DEVICE_TYPE]: mci.MCI_DEVTYPE_DIGITAL_VIDEO,
    [mci.MCI_DGV_CAN_STRETCH]: 1, [mci.MCI_DGV_MAX_WINDOWS]: 1, [mci.MCI_DGV_CAN_REVERSE]: 0, [mci.MCI_DGV_PALETTES]: 1,
  };
  protected override timeFormat: number = mci.MCI_FORMAT_FRAMES;
  protected override formats: number[] = [mci.MCI_FORMAT_MILLISECONDS, mci.MCI_FORMAT_FRAMES];
  private readonly size: { width: number; height: number };
  private readonly canvas: OffscreenCanvas;
  private picture: ImageData | null = null;
  private source: Box;
  private destination: Box | null = null;
  private ownWindow = 0;
  /** The window of the program that shows the film instead */
  private givenWindow = 0;
  private visible = true;

  constructor(emu: Emulator, movie: Movie, private readonly style: number | null, private readonly parent: number, private readonly title: string) {
    super(emu, movie);
    const { width, height } = movie.video ?? { width: 0, height: 0 };
    this.size = { width, height };
    this.source = { x: 0, y: 0, width, height };
    this.canvas = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
  }

  private window(hwnd: number): WindowInfo | null { return hwnd && this.emu.handles.getType(hwnd) === 'window' ? this.emu.handles.get<WindowInfo>(hwnd) : null; }

  /** The window that shows the film. It is made when it is needed for the first time */
  private get hwnd(): number {
    if (this.givenWindow) return this.givenWindow;
    if (this.window(this.ownWindow)) return this.ownWindow;
    const { emu, size: { width, height } } = this, { memory } = emu;
    const style = (this.style ?? (this.parent ? WS_POPUP : WS_OVERLAPPEDWINDOW)) & ~WS_VISIBLE, isFree = !(style & (WS_CHILD | WS_POPUP));
    const className = 'AVIWnd32', text = this.title.replace(/^.*\\/, ''), name = emu.allocHeap(className.length + 1), title = emu.allocHeap(text.length * 2 + 1), rect = emu.allocHeap(SIZEOF_RECT);
    memory.writeCString(name, className);
    memory.writeCString(title, text);
    [0, 0, width, height].forEach((side, i) => memory.writeU32(rect + i * 4, side));
    emu.callApi('USER32.DLL:AdjustWindowRect', rect, style >>> 0, 0);
    const [left, top, right, bottom] = [0, 4, 8, 12].map(at => memory.readI32(rect + at)), place = isFree ? CW_USEDEFAULT : 0;
    this.ownWindow = emu.callApi('USER32.DLL:CreateWindowExA', 0, name, title, style >>> 0, place, place, right - left, bottom - top, this.parent, 0, 0, 0);
    const wnd = this.window(this.ownWindow);
    if (wnd) wnd.repaint = hdc => this.draw(hdc);
    return this.ownWindow;
  }

  private clientOf(hwnd: number): { width: number; height: number } {
    const wnd = this.window(hwnd);
    if (!wnd) return { width: 0, height: 0 };
    const inset = clientInset(wnd);
    return { width: wnd.width - inset.x - inset.right, height: wnd.height - inset.y - inset.bottom };
  }
  private get target(): Box { return this.destination ?? { x: 0, y: 0, ...(this.givenWindow ? this.size : this.clientOf(this.ownWindow)) }; }

  override play(from: number | null, to: number | null, onEnd: () => void, flags: number): number {
    const error = super.play(from, to, onEnd, flags);
    if (!error && this.movie.video && !this.window(this.hwnd)?.visible) this.emu.callApi('USER32.DLL:ShowWindow', this.hwnd, SW_SHOW);
    return error;
  }

  protected override show(frame: number): void {
    const { movie, canvas } = this, { pixels } = movie;
    if (!pixels) return;
    movie.decode(frame);
    this.picture ??= new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer), canvas.width, canvas.height);
    canvas.getContext('2d')!.putImageData(this.picture, 0, 0);
    this.draw();
  }

  /** `given`: a device context to draw on, instead of the window */
  private draw(given = 0): void {
    const { emu, source, canvas } = this, hwnd = this.givenWindow || this.ownWindow;
    if (!this.visible || !this.picture || (!given && !this.window(hwnd)?.visible)) return;
    const hdc = given || emu.callApi('USER32.DLL:GetDC', hwnd), dc = emu.getDC(hdc), { x, y, width, height } = this.target;
    if (dc) {
      dc.ctx.imageSmoothingEnabled = false;
      dc.ctx.drawImage(canvas, source.x, source.y, source.width, source.height, x, y, width, height);
      emu.syncDCToCanvas(hdc);
    }
    if (!given) emu.callApi('USER32.DLL:ReleaseDC', hwnd, hdc);
  }

  override close(): void {
    super.close();
    if (this.window(this.ownWindow)) destroyWindow(this.emu, this.ownWindow);
  }

  override enable(sound: boolean, on: boolean): void {
    super.enable(sound, on);
    if (!sound) this.visible = on;
  }

  protected override ownStatus(item: number): number | undefined {
    const { video } = this.movie, wnd = this.window(this.givenWindow || this.ownWindow);
    switch (item) {
      case mci.MCI_DGV_STATUS_HWND: return this.hwnd;
      case mci.MCI_DGV_STATUS_HPAL: return 0;
      case mci.MCI_DGV_STATUS_SPEED: return NORMAL_SPEED;
      case mci.MCI_DGV_STATUS_FRAME_RATE: return video ? Math.round(1e6 / video.frameMs) : 0;
      case mci.MCI_DGV_STATUS_AUDIO: return this.isLoud ? 1 : 0;
      case mci.MCI_DGV_STATUS_VIDEO: return this.visible ? 1 : 0;
      case mci.MCI_DGV_STATUS_VOLUME: return this.loudness;
      case mci.MCI_DGV_STATUS_WINDOW_VISIBLE: return wnd?.visible ? 1 : 0;
      case mci.MCI_DGV_STATUS_WINDOW_MINIMIZED: return wnd?.minimized ? 1 : 0;
      case mci.MCI_DGV_STATUS_WINDOW_MAXIMIZED: return wnd?.maximized ? 1 : 0;
      case mci.MCI_DGV_STATUS_BITSPERPEL: return video?.bits ?? 0;
      case mci.MCI_DGV_STATUS_FORWARD: return 1;
      default: return undefined;
    }
  }

  override command(command: number, flags: number, params: number, wide: boolean): number | undefined {
    const { emu } = this, { memory } = emu, at = params + 4;
    const readBox = (): Box => {
      const [x, y, width, height] = [0, 4, 8, 12].map(offset => memory.readI32(at + offset));
      return { x, y, width, height };
    };
    const redraw = (): number => { emu.callApi('USER32.DLL:InvalidateRect', this.hwnd, 0, 1); this.draw(); return 0; };
    switch (command) {
      case mci.MCI_WINDOW: { // MCI_DGV_WINDOW_PARMS: callback, window, state, text
        if (flags & mci.MCI_DGV_WINDOW_HWND) {
          const hwnd = memory.readU32(at);
          if (hwnd && !this.window(hwnd)) return mci.MCIERR_NO_WINDOW;
          if (hwnd !== this.givenWindow && this.window(this.ownWindow)?.visible) emu.callApi('USER32.DLL:ShowWindow', this.ownWindow, 0);
          this.givenWindow = hwnd === this.ownWindow ? 0 : hwnd;
        }
        if (flags & mci.MCI_DGV_WINDOW_STATE) emu.callApi('USER32.DLL:ShowWindow', this.hwnd, memory.readU32(at + 4));
        if (flags & mci.MCI_DGV_WINDOW_TEXT) emu.callApi(`USER32.DLL:SetWindowText${wide ? 'W' : 'A'}`, this.hwnd, memory.readU32(at + 8));
        return 0;
      }
      case mci.MCI_PUT: { // MCI_DGV_RECT_PARMS: callback, left, top, width, height
        const box = flags & mci.MCI_DGV_RECT ? readBox() : null;
        if (flags & (mci.MCI_DGV_SOURCE | mci.MCI_DGV_VIDEO)) this.source = box ?? { x: 0, y: 0, ...this.size };
        else if (flags & (mci.MCI_DGV_DESTINATION | mci.MCI_DGV_FRAME)) this.destination = box;
        else if (flags & (mci.MCI_DGV_PLACE_WINDOW | mci.MCI_DGV_PUT_CLIENT)) {
          const wnd = this.window(this.hwnd);
          if (!wnd) return mci.MCIERR_NO_WINDOW;
          const { x, y, width, height } = box ?? { x: wnd.x, y: wnd.y, ...this.size }, inset = clientInset(wnd), whole = box && flags & mci.MCI_DGV_PLACE_WINDOW;
          emu.callApi('USER32.DLL:MoveWindow', this.hwnd, x, y, width + (whole ? 0 : inset.x + inset.right), height + (whole ? 0 : inset.y + inset.bottom), 1);
        } else return mci.MCIERR_MISSING_PARAMETER;
        return redraw();
      }
      case mci.MCI_WHERE: {
        const wnd = this.window(this.hwnd), isMost = flags & mci.MCI_DGV_WHERE_MAX;
        const box = flags & (mci.MCI_DGV_SOURCE | mci.MCI_DGV_VIDEO) ? (isMost ? { x: 0, y: 0, ...this.size } : this.source)
          : flags & (mci.MCI_DGV_DESTINATION | mci.MCI_DGV_FRAME) ? (isMost ? { x: 0, y: 0, ...this.clientOf(this.hwnd) } : this.target)
            : flags & mci.MCI_DGV_PLACE_WINDOW ? (isMost ? { x: 0, y: 0, width: emu.screenWidth, height: emu.screenHeight } : wnd) : null;
        if (!box) return mci.MCIERR_MISSING_PARAMETER;
        [box.x, box.y, box.width, box.height].forEach((value, i) => memory.writeU32(at + i * 4, value >>> 0));
        return 0;
      }
      case mci.MCI_UPDATE: // MCI_DGV_UPDATE_PARMS: callback, rectangle, device context
        this.draw(flags & mci.MCI_DGV_UPDATE_HDC ? memory.readU32(params + 20) : 0);
        return 0;
      case mci.MCI_STEP: { // MCI_DGV_STEP_PARMS: callback, frames
        if (!this.movie.video) return mci.MCIERR_UNSUPPORTED_FUNCTION;
        const count = flags & mci.MCI_DGV_STEP_FRAMES ? memory.readI32(at) : 1, { frameMs, video, timeMs } = this.movie;
        const frame = Math.floor(timeMs / frameMs + 1e-6) + (flags & mci.MCI_DGV_STEP_REVERSE ? -count : count);
        if (frame < 0 || frame > video.frames.length) return mci.MCIERR_OUTOFRANGE;
        this.pause();
        this.movie.seek(frame * frameMs);
        this.show(Math.min(frame, video.frames.length - 1));
        return 0;
      }
      case mci.MCI_SETAUDIO: // MCI_DGV_SETAUDIO_PARMS: callback, item, value
        if (flags & (mci.MCI_SET_ON | mci.MCI_SET_OFF)) this.enable(true, !!(flags & mci.MCI_SET_ON));
        if (!(flags & mci.MCI_DGV_SETAUDIO_ITEM)) return 0;
        if (memory.readU32(at) !== mci.MCI_DGV_SETAUDIO_VOLUME || !(flags & mci.MCI_DGV_SETAUDIO_VALUE)) return mci.MCIERR_UNSUPPORTED_FUNCTION;
        this.setVolume(Math.min(FULL_VOLUME, memory.readU32(at + 4)));
        return 0;
      case mci.MCI_REALIZE: return 0;
      default: return super.command(command, flags, params, wide);
    }
  }
}
