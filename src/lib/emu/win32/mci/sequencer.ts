import type { Emulator } from '../../emulator';
import { MidiPlayer } from '../../../midi/player';
import { msToTick, parseMidiFile, tickToMs } from '../../../midi/smf';
import { getMidiSynth } from '../../../midi/synth';
import * as mci from './constants';
import type { MciDevice } from './device';

const SONG_POINTERS_PER_QUARTER = 4;

/** An open MCI sequencer, with or without a MIDI file */
export class Sequencer implements MciDevice {
  readonly type = mci.MCI_DEVTYPE_SEQUENCER;
  readonly product = 'MIDI Sequencer';
  readonly caps = SEQUENCER_CAPS;
  private timeFormat = mci.MCI_FORMAT_MILLISECONDS;
  private paused = false;
  private endMs = Infinity;

  private constructor(private readonly player: MidiPlayer | null) {}

  /** Null when `file` is not a MIDI file */
  static open(emu: Emulator, file: ArrayBuffer | null): Sequencer | null {
    if (!file) return new Sequencer(null);
    const song = parseMidiFile(new Uint8Array(file));
    if (!song) return null;
    return new Sequencer(new MidiPlayer(song, getMidiSynth(emu.audioContext), () => !emu.halted));
  }

  get canPlay(): boolean { return !!this.player; }

  /** `from` and `to` are in the time format; `onEnd` is called when the end is reached */
  play(from: number | null, to: number | null, onEnd: () => void): number {
    const { player } = this;
    if (!player) return mci.MCIERR_DEVICE_NOT_READY;
    const { durationMs } = player.song;
    const start = from === null ? null : this.toMs(from), end = to === null ? durationMs : this.toMs(to);
    if ((start ?? 0) > durationMs || end > Math.ceil(durationMs) || (start ?? 0) > end) return mci.MCIERR_OUTOFRANGE;
    if (to !== null || !this.paused) this.endMs = end;
    if (start !== null) player.seek(start);
    else if (player.positionMs >= this.endMs) player.seek(0);
    this.paused = false;
    player.play(this.endMs, onEnd);
    return 0;
  }

  pause(): void {
    this.paused ||= !!this.player?.playing;
    this.player?.stop();
  }

  stop(): void {
    this.paused = false;
    this.player?.stop();
  }

  close(): void { this.stop(); }

  seek(flags: number, to: number): number {
    const { player } = this;
    if (!player) return mci.MCIERR_DEVICE_NOT_READY;
    const { durationMs } = player.song;
    let ms: number;
    if (flags & mci.MCI_SEEK_TO_START) ms = 0;
    else if (flags & mci.MCI_SEEK_TO_END) ms = durationMs;
    else if (flags & mci.MCI_TO) ms = this.toMs(to);
    else return mci.MCIERR_MISSING_PARAMETER;
    if (ms > Math.ceil(durationMs)) return mci.MCIERR_OUTOFRANGE;
    this.stop();
    player.seek(ms);
    return 0;
  }

  setTimeFormat(format: number): number {
    if (format !== mci.MCI_FORMAT_MILLISECONDS && format !== mci.MCI_SEQ_FORMAT_SONGPTR) return mci.MCIERR_UNSUPPORTED_FUNCTION;
    this.timeFormat = format;
    return 0;
  }

  /** Undefined for an item that a sequencer does not have */
  status(item: number, start: boolean): number | undefined {
    const { player } = this;
    switch (item) {
      case mci.MCI_STATUS_LENGTH: return this.fromMs(player?.song.durationMs ?? 0);
      case mci.MCI_STATUS_POSITION: return start ? 0 : this.fromMs(player?.positionMs ?? 0);
      case mci.MCI_STATUS_NUMBER_OF_TRACKS: case mci.MCI_STATUS_CURRENT_TRACK: return 1;
      case mci.MCI_STATUS_MODE:
        if (!player) return mci.MCI_MODE_NOT_READY;
        if (player.playing) return mci.MCI_MODE_PLAY;
        return this.paused ? mci.MCI_MODE_PAUSE : mci.MCI_MODE_STOP;
      case mci.MCI_STATUS_MEDIA_PRESENT: case mci.MCI_STATUS_READY: return player ? 1 : 0;
      case mci.MCI_STATUS_TIME_FORMAT: return this.timeFormat;
      case mci.MCI_SEQ_STATUS_DIVTYPE: return player && !player.song.ticksPerQuarter ? mci.MCI_SEQ_DIV_SMPTE_24 : mci.MCI_SEQ_DIV_PPQN;
      default: return undefined;
    }
  }

  private get ticksPerUnit(): number { return (this.player?.song.ticksPerQuarter ?? 0) / SONG_POINTERS_PER_QUARTER; }

  private toMs(value: number): number {
    return this.timeFormat === mci.MCI_SEQ_FORMAT_SONGPTR && this.player ? tickToMs(this.player.song, value * this.ticksPerUnit) : value;
  }

  private fromMs(ms: number): number {
    if (this.timeFormat !== mci.MCI_SEQ_FORMAT_SONGPTR || !this.player || !this.ticksPerUnit) return Math.round(ms);
    return Math.floor(msToTick(this.player.song, ms) / this.ticksPerUnit);
  }
}

/** What MCI_GETDEVCAPS tells of a sequencer */
export const SEQUENCER_CAPS: Record<number, number> = {
  [mci.MCI_GETDEVCAPS_CAN_RECORD]: 0, [mci.MCI_GETDEVCAPS_HAS_AUDIO]: 1, [mci.MCI_GETDEVCAPS_HAS_VIDEO]: 0,
  [mci.MCI_GETDEVCAPS_DEVICE_TYPE]: mci.MCI_DEVTYPE_SEQUENCER, [mci.MCI_GETDEVCAPS_USES_FILES]: 1,
  [mci.MCI_GETDEVCAPS_COMPOUND_DEVICE]: 1, [mci.MCI_GETDEVCAPS_CAN_EJECT]: 0, [mci.MCI_GETDEVCAPS_CAN_PLAY]: 1, [mci.MCI_GETDEVCAPS_CAN_SAVE]: 0,
};
