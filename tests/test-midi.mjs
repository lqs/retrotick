/**
 * MIDI files, the MCI sequencer that plays them and mirrored StretchBlt.
 *
 * Run: timeout 20 npx tsx tests/test-midi.mjs
 */
import { installSoftCanvas } from './soft-canvas.mjs';
import { parseMidiFile } from '../src/lib/midi/smf.ts';
import { MidiPlayer } from '../src/lib/midi/player.ts';
import { Sequencer } from '../src/lib/emu/win32/mci/sequencer.ts';
import { TONES } from '../src/lib/midi/tones.ts';
import { findDrum } from '../src/lib/midi/drums.ts';
import { stretchBlt } from '../src/lib/emu/stretch.ts';

let passed = 0, failed = 0;
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a === b) passed++;
  else { failed++; console.error(`  FAIL: ${msg}: expected ${b}, got ${a}`); }
}

const chunk = (tag, bytes) => [...Buffer.from(tag), 0, 0, bytes.length >> 8, bytes.length & 0xFF, ...bytes];
const midi = (division, ...tracks) => new Uint8Array([
  ...chunk('MThd', [0, 1, 0, tracks.length, division >> 8, division & 0xFF]), ...tracks.flatMap(track => chunk('MTrk', track)),
]);
const END = [0x00, 0xFF, 0x2F, 0x00];

// 100 ticks a quarter; the tempo goes from 500 ms to 250 ms a quarter at tick 100
const file = midi(100,
  [0, 0xFF, 0x51, 3, 0x07, 0xA1, 0x20, 100, 0xFF, 0x51, 3, 0x03, 0xD0, 0x90, ...END],
  [0, 0xC0, 5, 0, 0x90, 60, 100, 50, 60, 0, 0x81, 0x16, 0x90, 64, 100, 0, 0xF0, 3, 0x7E, 0x09, 0xF7, 0, 0x80, 64, 0, ...END]);
const song = parseMidiFile(file);
eq(song.events.map(e => [e.ms, e.data[0]]), [[0, 0xC0], [0, 0x90], [250, 0x90], [750, 0x90], [750, 0xF0], [750, 0x80]], 'times, tempo change, running status');
eq(song.events[2].data, [0x90, 60, 0], 'running status keeps the note');
eq(song.events[4].data, [0xF0, 0x7E, 0x09, 0xF7], 'system exclusive message');
eq(song.durationMs, 750, 'duration');
eq(parseMidiFile(new Uint8Array(20)), null, 'not a MIDI file');
const rmi = new Uint8Array([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('RMIDdata'), 0, 0, 0, 0, ...file]);
eq(parseMidiFile(rmi).durationMs, 750, 'MIDI file inside a RIFF file');
eq(parseMidiFile(midi(0xE728, [100, 0x90, 60, 1, ...END])).durationMs, 100, '25 frames of 40 ticks a second');

const sent = [], output = { send: data => sent.push(data), silence: () => sent.push('silence') };
const player = new MidiPlayer(song, output, () => true);
player.seek(500);
await new Promise(done => player.play(Infinity, done));
eq(sent.slice(1), [[0xC0, 5], [0x90, 64, 100], [0xF0, 0x7E, 0x09, 0xF7], [0x80, 64, 0], 'silence'], 'playing from the middle restores the instrument');
eq([player.playing, player.positionMs], [false, 750], 'stops at the end');

const isSound = ({ data }) => data.every(Number.isFinite) && data.some(v => Math.abs(v) > 0.05) && data.every(v => Math.abs(v) < 2);
eq(TONES.length, 128, 'all General MIDI instruments');
eq(TONES.flatMap((tone, i) => (tone.every(layer => isSound(layer.wave(261.63))) ? [] : [i])), [], 'every instrument sounds');
eq(Array.from({ length: 47 }, (_, i) => i + 35).filter(key => !isSound(findDrum(0, key).wave())), [], 'every drum sounds');
/** Strength of a frequency in a sound */
const strength = ({ data }, hz) => { let re = 0, im = 0; data.forEach((v, i) => { re += v * Math.cos(i * hz * Math.PI / 16000); im += v * Math.sin(i * hz * Math.PI / 16000); }); return Math.hypot(re, im); };
const string = TONES[24][0].wave(220);
eq([strength(string, 220) > 20 * strength(string, 207), string.hz], [true, 220], 'a plucked string is in tune');

const LENGTH = 1, POSITION = 2, MODE = 4, STOP = 525, PLAY = 526, PAUSE = 529, SONGPTR = 0x4001, TO = 8;
const sequencer = Sequencer.open({ halted: false }, file.buffer);
eq(Sequencer.open({}, new ArrayBuffer(30)), null, 'the sequencer refuses other files');
eq([sequencer.status(MODE), sequencer.status(LENGTH)], [STOP, 750], 'stopped sequencer');
eq([sequencer.play(400, null, () => {}), sequencer.status(MODE)], [0, PLAY], 'playing');
sequencer.pause();
eq([sequencer.status(MODE), sequencer.status(POSITION) >= 400], [PAUSE, true], 'paused');
eq([sequencer.seek(TO, 100), sequencer.status(POSITION), sequencer.status(MODE)], [0, 100, STOP], 'seek');
eq(sequencer.seek(TO, 9999), 282, 'seek beyond the end');
sequencer.setTimeFormat(SONGPTR);
eq(sequencer.status(LENGTH), 8, 'length in song pointers');
eq([sequencer.seek(TO, 4), sequencer.setTimeFormat(0), sequencer.status(POSITION)], [0, 0, 500], 'seek to a song pointer');

installSoftCanvas(8, 8);
const SRCCOPY = 0xCC0020;
const canvas = width => { const c = new OffscreenCanvas(width, 1); return { canvas: c, ctx: c.getContext('2d') }; };
const source = canvas(4);
const pixels = source.ctx.getImageData(0, 0, 4, 1);
pixels.data.set([10, 20, 30, 40].flatMap(v => [v, v, v, 255]));
source.ctx.putImageData(pixels, 0, 0);
const row = (to, from) => {
  const dc = canvas(4);
  stretchBlt(dc, { y: 0, height: 1, ...to }, source.canvas, { y: 0, height: 1, ...from }, SRCCOPY);
  const { data } = dc.ctx.getImageData(0, 0, 4, 1);
  return [0, 4, 8, 12].map(i => data[i]);
};
eq(row({ x: 0, width: 4 }, { x: 0, width: 4 }), [10, 20, 30, 40], 'StretchBlt');
eq(row({ x: 0, width: 4 }, { x: 3, width: -4 }), [40, 30, 20, 10], 'StretchBlt mirrors a negative source width');
eq(row({ x: 3, width: -4 }, { x: 0, width: 4 }), [40, 30, 20, 10], 'StretchBlt mirrors a negative destination width');
eq(row({ x: 3, width: -4 }, { x: 3, width: -4 }), [10, 20, 30, 40], 'StretchBlt with both negative');

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
