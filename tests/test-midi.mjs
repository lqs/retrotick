/**
 * MIDI files, the MCI sequencer that plays them and mirrored StretchBlt.
 *
 * Run: timeout 20 npx tsx tests/test-midi.mjs
 */
import { installSoftCanvas } from './soft-canvas.mjs';
import { parseMidiFile } from '../src/lib/midi/smf.ts';
import { MidiPlayer } from '../src/lib/midi/player.ts';
import { Sequencer } from '../src/lib/emu/win32/mci/sequencer.ts';
import { readPublicFile } from '../src/lib/emu/public-files.ts';
import { Models } from '../src/lib/midi/models.ts';
import { computeSound, soundOfDrum, soundOfTone } from '../src/lib/midi/sounds.ts';
import { findDrum } from '../src/lib/midi/drum-sets.ts';
import { findTone, PROGRAMS, toneId, TONES } from '../src/lib/midi/tone-map.ts';
import { Parts } from '../src/lib/midi/parts.ts';
import { RATE } from '../src/lib/midi/waves.ts';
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

// An output that has to get its sounds ready first
let ready;
const slow = new MidiPlayer(song, { ...output, prepare: events => { sent.length = 0; sent.push(events.length); return new Promise(done => { ready = done; }); } }, () => true);
slow.seek(500);
slow.play(Infinity, () => {});
await new Promise(done => setTimeout(done, 60));
eq([slow.playing, slow.positionMs, sent.slice(0, 1)], [true, 500, [4]], 'the clock waits for the sounds');
ready();
await new Promise(done => setTimeout(done, 60));
eq([slow.playing, slow.positionMs > 500], [true, true], 'the song starts when they are ready');
slow.stop();
slow.play(Infinity, () => {});
slow.stop();
ready();
await new Promise(done => setTimeout(done, 10));
eq([slow.playing, sent.at(-1)], [false, 'silence'], 'stopped before it started');

const models = new Models(JSON.parse(new TextDecoder().decode(await readPublicFile('midi/instruments.json'))));
const isSound = wave => !!wave && [wave.data, ...(wave.right ? [wave.right] : [])].every(data =>
  data.every(Number.isFinite) && data.some(v => Math.abs(v) > 0.05) && data.every(v => Math.abs(v) < 4));
const ids = Object.keys(TONES).map(Number), tones = Object.fromEntries(ids.map(id => [id, TONES[id].map((_, layer) => computeSound(soundOfTone(id, layer, 60, 100), models))]));
eq(Array.from({ length: PROGRAMS }, (_, i) => i).filter(program => !TONES[program]), [], 'all General MIDI instruments');
eq(ids.filter(id => !tones[id].every(isSound)).map(id => [id % PROGRAMS, id >> 7]), [], 'every instrument and variation sounds');
eq(ids.length - PROGRAMS, 94, 'number of variations');

// The bank counts for the next program change, and an empty place falls back to a tone of the same family
eq([findTone(24, 8), findTone(24, 9), findTone(24, 20), findTone(24, 40), findTone(24, 7), findTone(24, 127)].map(id => id >> 7), [8, 8, 16, 32, 0, 0], 'variations that are missing');
const parts = new Parts(), chosen = (...messages) => { for (const message of messages) parts.send(message); return [parts.all[0].tone % PROGRAMS, parts.all[0].tone >> 7]; };
eq([chosen([0xB0, 0, 8], [0xC0, 24]), chosen([0xB0, 0, 16]), chosen([0xC0, 25])], [[24, 8], [24, 8], [25, 16]], 'bank select waits for the program change');
eq(parts.send([0xF0, 0x7E, 0x7F, 9, 1, 0xF7]), true, 'General MIDI on is a reset');
eq(chosen([0xB0, 0, 8], [0xC0, 24]), [24, 0], 'General MIDI has no variations');
eq([parts.send([0xF0, 0x41, 0x10, 0x42, 0x12, 0x40, 0, 0x7F, 0, 0x41, 0xF7]), chosen([0xF0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0, 8, 24, 0x0F, 0xF7])], [true, [24, 8]], 'a system exclusive message chooses a variation');
parts.send([0xF0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x15, 2, 0x18, 0xF7]);
eq([0, 9].map(i => parts.all[i].drums), [true, true], 'a second part for the drums');
parts.send([0xF0, 0x7E, 0x7F, 9, 3, 0xF7]);
eq([chosen([0xB0, 0, 121], [0xB0, 32, 0], [0xC0, 24]), parts.all[0].drums], [[24, 0], false], 'melody bank of General MIDI 2');
chosen([0xB0, 0, 120], [0xC0, 0]);
eq(parts.all[0].drums, true, 'drum bank of General MIDI 2');
const judged = new Map(), drumSounds = (program, key) => {
  const drum = findDrum(program, key);
  if (!judged.has(drum)) judged.set(drum, isSound(computeSound(soundOfDrum(program, key, 100), models)));
  return judged.get(drum);
};
const silentDrums = (program, from, to) => Array.from({ length: to - from + 1 }, (_, i) => i + from).filter(key => findDrum(program, key) && !drumSounds(program, key));
const missingDrums = (program, from, to) => Array.from({ length: to - from + 1 }, (_, i) => i + from).filter(key => !findDrum(program, key));
for (const program of [0, 8, 16, 24, 25, 32, 40, 48, 127]) eq([missingDrums(program, 35, 81), silentDrums(program, 27, 108)], [[], []], `every drum of set ${program} sounds`);
eq([missingDrums(56, 47, 84), silentDrums(56, 27, 108)], [[], []], 'every sound effect sounds');
for (const program of [0, 52, 75, 104, 107, 116, toneId(4, 24), toneId(14, 8)]) eq([36, 48, 72, 84, 96].filter(key => !TONES[program].every((_, layer) => isSound(computeSound(soundOfTone(program, layer, key, 100), models)))), [], `instrument ${program} sounds over the whole keyboard`);
/** Strength of a frequency in the first second of a sound */
const strength = ({ data }, hz) => {
  let re = 0, im = 0;
  data.subarray(0, RATE).forEach((v, i) => { re += v * Math.cos((i * hz * 2 * Math.PI) / RATE); im += v * Math.sin((i * hz * 2 * Math.PI) / RATE); });
  return Math.hypot(re, im);
};
const [string] = tones[24];
eq([strength(string, 261.63) > 20 * strength(string, 247), Math.round(string.hz)], [true, 262], 'a plucked string is in tune');
/** Step between the end of the loop and its start, against the largest step inside it */
const seam = ({ data, loopStart }) => {
  const start = Math.round(loopStart * RATE);
  let largest = 0;
  for (let i = start + 1; i < data.length; i++) largest = Math.max(largest, Math.abs(data[i] - data[i - 1]));
  return Math.abs(data[start] - data[data.length - 1]) / largest;
};
eq(Object.values(tones).flat().filter(wave => wave.loopStart && seam(wave) > 1.05).length, 0, 'loops have no seam');
// A tube that is blown has to find its pitch by itself
for (const program of [75, 76, 77, 78]) {
  const [wave] = tones[program], cents = 1200 * Math.log2(wave.hz / 261.63);
  eq([Math.abs(cents) < 15, strength(wave, wave.hz) > 10 * strength(wave, wave.hz * 1.06)], [true, true], `pipe ${program} is in tune`);
}
const [soft, loud] = [30, 120].map(velocity => computeSound(soundOfTone(56, 0, 60, velocity), models));
const brightness = wave => strength(wave, wave.hz * 12) / strength(wave, wave.hz);
eq(brightness(loud) > 2 * brightness(soft), true, 'a trumpet is brighter when it is played louder');
const [gentle, hard] = [30, 120].map(velocity => computeSound(soundOfTone(4, 0, 48, velocity), models)), bark = wave => strength(wave, wave.hz * 3) / strength(wave, wave.hz);
eq(bark(hard) > 2 * bark(gentle), true, 'an electric piano barks when it is struck hard');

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
