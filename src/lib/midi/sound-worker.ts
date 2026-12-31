import { Measurements } from './measured';
import { computeSound, type SoundKey } from './sounds';
import type { Wave } from './waves';

/** The first message brings the measurements, every other one asks for a sound */
export type SoundRequest = { measurements: string } | { id: string; key: SoundKey };

const scope = self as unknown as { onmessage: (event: MessageEvent<SoundRequest>) => void; postMessage(message: unknown, transfer: Transferable[]): void };
let measurements: Measurements;

scope.onmessage = ({ data: request }) => {
  if ('measurements' in request) { measurements = new Measurements(JSON.parse(request.measurements)); return; }
  const { id, key } = request;
  let wave: Wave | null = null;
  try { wave = computeSound(key, measurements); } catch (error) { console.warn('[MIDI]', id, error); }
  scope.postMessage({ id, wave }, wave ? [wave.data.buffer, ...(wave.right ? [wave.right.buffer] : [])] : []);
};
