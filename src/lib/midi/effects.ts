import { createRandom } from './waves';

const REVERB_SECONDS = 2.2, PRE_DELAY = 0.018;

/** The echo of a hall, computed: noise whose highs die away sooner, after a few early reflections */
function hall(context: BaseAudioContext): AudioBuffer {
  const rate = context.sampleRate, buffer = context.createBuffer(2, Math.ceil(REVERB_SECONDS * rate), rate);
  for (let side = 0; side < 2; side++) {
    const data = buffer.getChannelData(side), random = createRandom(side + 11), first = Math.floor(PRE_DELAY * rate);
    let low = 0;
    for (let i = first; i < data.length; i++) {
      const t = (i - first) / rate, damping = 1 - Math.exp(-2 * Math.PI * (900 + 7000 * Math.exp(-t * 2.2)) / rate);
      low += damping * (random() * 2 - 1 - low);
      data[i] = low * 10 ** ((-3 * t) / REVERB_SECONDS) * Math.min(1, t / 0.03 + 0.15);
    }
    for (let echo = 0; echo < 7; echo++) data[Math.floor((0.007 + random() * 0.06) * rate)] += (random() < 0.5 ? -1 : 1) * 0.5 * 0.8 ** echo;
  }
  return buffer;
}

/** A send effect: what is connected to the result comes out of `output` as reverberation */
export function createReverb(context: BaseAudioContext, output: AudioNode): AudioNode {
  const reverb = new ConvolverNode(context, { buffer: hall(context) }), input = new GainNode(context, { gain: 0.9 });
  input.connect(reverb).connect(output);
  return input;
}

/** The same for a chorus: two copies whose delay swings in opposite directions */
export function createChorus(context: BaseAudioContext, output: AudioNode): AudioNode {
  const input = new GainNode(context), swing = new OscillatorNode(context, { frequency: 0.45 });
  for (const side of [-1, 1]) {
    const delay = new DelayNode(context, { delayTime: 0.012, maxDelayTime: 0.05 });
    swing.connect(new GainNode(context, { gain: side * 0.0035 })).connect(delay.delayTime);
    input.connect(delay).connect(new StereoPannerNode(context, { pan: side * 0.8 })).connect(output);
  }
  swing.start();
  return input;
}
