/** A program that writes 100 ms ahead of the play cursor, once per uneven picture, is heard as it wrote */
import assert from 'node:assert';
import { Mixer } from '../src/lib/emu/win32/dsound/mixer.ts';

const RATE = 44100, VOICE_RATE = 22050, FRAMES = 32768, AHEAD = 0.1 * VOICE_RATE;
globalThis.currentFrame = 0;
let clock = 0, processor = null, ticks = null;
globalThis.performance = { now: () => clock * 1000 };
globalThis.setInterval = run => { ticks = run; return 1; };
globalThis.clearInterval = () => { ticks = null; };
globalThis.AudioWorkletProcessor = class { port = {}; };
globalThis.registerProcessor = (_name, type) => { globalThis.Processor = type; };
globalThis.AudioWorkletNode = class {
  port = { postMessage: data => processor?.port.onmessage({ data }) };
  constructor() { processor = new globalThis.Processor(); }
  connect() {} disconnect() {}
};
const addModule = async url => { const code = await (await fetch(url)).text(); new Function('registerProcessor', 'AudioWorkletProcessor', code)(globalThis.registerProcessor, globalThis.AudioWorkletProcessor); };
const audioContext = {
  state: 'running', sampleRate: RATE, get currentTime() { return clock; }, destination: {}, audioWorklet: { addModule },
  createBuffer: () => ({ copyToChannel() {} }), createBufferSource: () => ({ connect() {}, start() {} }),
};
const bytes = new Uint8Array(FRAMES * 2), guest = new Int16Array(bytes.buffer);
const mixer = new Mixer({ audioContext, memory: { slice: (at, length) => bytes.slice(at, at + length) } });
const voice = { address: 0, size: bytes.length, format: { channels: 1, sampleRate: VOICE_RATE, bits: 16 }, frequency: VOICE_RATE, volume: 0, pan: 0, looping: false, position: 0, since: 0 };

mixer.play({ ...voice, size: 200 }, false); // loads the worklet
await new Promise(resolve => setTimeout(resolve, 50));
mixer.play(voice, true);

// The sample that the program writes at each place of its endless sound
const tone = frame => Math.round(20000 * Math.sin(frame / 9));
const heard = [];
let painted = 0, laps = 0, last = 0, nextPaint = 0, nextTick = 0, pictures = 0;
while (heard.length < RATE * 6) {
  clock = globalThis.currentFrame / RATE;
  // Every second the page does nothing for a while
  const busy = clock % 1 < 0.03;
  if (!busy && clock >= nextPaint) {
    const { play } = mixer.cursors(voice);
    if (play < last) laps++;
    last = play;
    const end = Math.floor(laps * FRAMES + play + AHEAD);
    for (; painted < end; painted++) guest[painted % FRAMES] = tone(painted);
    mixer.written(voice);
    nextPaint = clock + [0.033, 0.016, 0.045, 0.033, 0.066][pictures++ % 5];
  }
  if (!busy && clock >= nextTick) { ticks?.(); nextTick = clock + 0.02; }
  const output = [new Float32Array(128), new Float32Array(128)];
  processor?.process([], [output]);
  heard.push(...output[0]);
  globalThis.currentFrame += 128;
}

const first = heard.findIndex((value, i) => i > 4000 && Math.abs(value) > 0);
let largest = 0, jumps = 0;
for (let i = first + 1; i < heard.length; i++) {
  const step = Math.abs(heard[i] - heard[i - 1]);
  largest = Math.max(largest, step);
  if (step > 0.05) jumps++;
}
assert.equal(jumps, 0, `${jumps} jumps, the largest of ${largest}`);
const energy = heard.slice(RATE).reduce((sum, value) => sum + value * value, 0) / (heard.length - RATE);
assert.ok(Math.abs(energy - (20000 / 32768) ** 2 / 2) < 0.005, `energy ${energy}`);
mixer.stop(voice);
assert.equal(ticks, null);
console.log('PASS', { largest });
