// Which tone or drum set each of the sixteen parts plays, as the messages of a song choose it
import { findTone } from './tone-map';

const PARTS = 16, DRUM_PART = 9;
const BANK = 0, BANK_LOW = 32;
/** Banks of General MIDI 2; there the lower half of the number tells the variation */
const GM2_DRUMS = 120, GM2_MELODY = 121;

type Mode = 'gs' | 'gm' | 'gm2';

export class Part {
  drums = false;
  /** Number of the drum set */
  program = 0;
  tone = 0;
  private mode: Mode = 'gs';
  private bank = 0;
  private bankLow = 0;

  constructor(readonly number: number) { this.reset('gs'); }

  reset(mode: Mode): void {
    this.mode = mode;
    this.drums = this.number === DRUM_PART;
    this.bank = this.bankLow = this.program = this.tone = 0;
  }

  /** The bank counts only for the program changes that come after it */
  control(controller: number, value: number): void {
    if (controller === BANK) this.bank = value;
    else if (controller === BANK_LOW) this.bankLow = value;
  }

  change(program: number): void {
    const { mode, bank, bankLow } = this;
    this.program = program;
    if (mode === 'gm2' && bank) this.drums = bank === GM2_DRUMS;
    const low = mode === 'gm2' && bank === GM2_MELODY;
    this.tone = mode === 'gm' ? program : findTone(program, low ? bankLow : bank);
  }
}

export class Parts {
  readonly all = Array.from({ length: PARTS }, (_, i) => new Part(i));

  /** True when the message resets the synthesizer */
  send([status, first, second, ...more]: number[]): boolean {
    if (status >= 0xF0) return this.system([status, first, second, ...more]);
    const part = this.all[status & 0xF];
    if ((status & 0xF0) === 0xC0) part.change(first);
    else if ((status & 0xF0) === 0xB0) part.control(first, second);
    return false;
  }

  private system(data: number[]): boolean {
    const message = data.map(byte => byte.toString(16).padStart(2, '0')).join(' ');
    const mode: Mode | undefined = /^f0 7e .. 09 01/.test(message) ? 'gm' : /^f0 7e .. 09 03/.test(message) ? 'gm2' : /^f0 41 .. 42 12 (40 00 7f 00|00 00 7f)/.test(message) ? 'gs' : undefined;
    if (mode) { for (const part of this.all) part.reset(mode); return true; }
    const [, kind] = /^f0 41 .. 42 12 40 1. (00|15)/.exec(message) ?? [];
    if (!kind) return false;
    // The tenth part comes first in the addresses
    const block = data[6] & 0xF, part = this.all[block === 0 ? DRUM_PART : block <= DRUM_PART ? block - 1 : block];
    if (kind === '15') part.drums = data[8] > 0;
    else { part.control(BANK, data[8]); part.change(data[9]); }
    return false;
  }
}
