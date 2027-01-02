import { Models } from './models';
import { computeSound, type SoundKey } from './sounds';
import type { Wave } from './waves';

/** The first message brings the models, every other one asks for a sound */
export type SoundRequest = { models: string } | { id: string; key: SoundKey };

const scope = self as unknown as { onmessage: (event: MessageEvent<SoundRequest>) => void; postMessage(message: unknown, transfer: Transferable[]): void };
let models: Models;

scope.onmessage = ({ data: request }) => {
  if ('models' in request) { models = new Models(JSON.parse(request.models)); return; }
  const { id, key } = request;
  let wave: Wave | null = null;
  try { wave = computeSound(key, models); } catch (error) { console.warn('[MIDI]', id, error); }
  scope.postMessage({ id, wave }, wave ? [wave.data.buffer, ...(wave.right ? [wave.right.buffer] : [])] : []);
};
