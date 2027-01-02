const PROCESSOR = 'sound-window';
const RING_FRAMES = 1 << 15;
const APPEND_SECONDS = 0.05; // how far ahead pieces are added that cannot be changed again

/** Plays what it was last told about each frame, so that sound can be replaced until it is heard */
const processorCode = `
registerProcessor('${PROCESSOR}', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ring = [new Float32Array(${RING_FRAMES}), new Float32Array(${RING_FRAMES})];
    this.ended = false;
    this.port.onmessage = ({ data }) => {
      if (!data) { this.ended = true; return; }
      const first = Math.max(data.start, currentFrame), end = Math.min(data.start + data.channels[0].length, currentFrame + ${RING_FRAMES});
      data.channels.forEach((samples, c) => { for (let f = first; f < end; f++) this.ring[c][f & ${RING_FRAMES - 1}] = samples[f - data.start]; });
    };
  }
  process(inputs, [output]) {
    output.forEach((samples, c) => {
      for (let i = 0; i < samples.length; i++) {
        const at = (currentFrame + i) & ${RING_FRAMES - 1};
        samples[i] = this.ring[c][at];
        this.ring[c][at] = 0;
      }
    });
    return !this.ended;
  }
});`;

const loading = new WeakMap<BaseAudioContext, Promise<void>>();
const ready = new WeakSet<BaseAudioContext>();

function load(ctx: AudioContext): void {
  if (loading.has(ctx) || !ctx.audioWorklet) return; // only pages from secure origins have worklets
  const url = URL.createObjectURL(new Blob([processorCode], { type: 'application/javascript' }));
  loading.set(ctx, ctx.audioWorklet.addModule(url).then(() => { ready.add(ctx); }, () => { /* pieces are added instead */ })
    .finally(() => URL.revokeObjectURL(url)));
}

/** Where mixed sound goes. Frames are counted as by the AudioContext */
export class SoundOutput {
  private node: AudioWorkletNode | null = null;
  private added = 0; // frame up to which pieces are added

  constructor(readonly ctx: AudioContext) { load(ctx); }

  /** Sound from frame `start` on, in place of what was written for these frames before */
  write(start: number, left: Float32Array<ArrayBuffer>, right: Float32Array<ArrayBuffer>): void {
    const { ctx } = this;
    if (!this.node && !ready.has(ctx)) { this.add(start, left, right); return; }
    if (!this.node) {
      this.node = new AudioWorkletNode(ctx, PROCESSOR, { numberOfInputs: 0, outputChannelCount: [2] });
      this.node.connect(ctx.destination);
    }
    const heard = Math.max(0, this.added - start); // the last pieces still play
    if (heard >= left.length) return;
    const channels = heard ? [left.slice(heard), right.slice(heard)] : [left, right];
    this.node.port.postMessage({ start: start + heard, channels }, channels.map(samples => samples.buffer));
  }

  private add(start: number, left: Float32Array<ArrayBuffer>, right: Float32Array<ArrayBuffer>): void {
    const { ctx } = this;
    const first = Math.max(start, this.added), end = Math.min(start + left.length, start + Math.ceil(APPEND_SECONDS * ctx.sampleRate));
    if (end <= first) return;
    const buffer = ctx.createBuffer(2, end - first, ctx.sampleRate);
    [left, right].forEach((samples, c) => buffer.copyToChannel(samples.subarray(first - start, end - start), c));
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(first / ctx.sampleRate);
    this.added = end;
  }

  /** Silence, until the next `write` */
  close(): void {
    this.node?.port.postMessage(null);
    this.node?.disconnect();
    this.node = null;
  }
}
