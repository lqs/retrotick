/** Read a file from `public/`; works in the browser and in Node */
export async function readPublicFile(name: string): Promise<ArrayBuffer> {
  const { process } = globalThis as { process?: { versions?: { node?: string } } };
  if (process?.versions?.node) {
    const fsModule = 'node:fs/promises';
    const { readFile } = await import(/* @vite-ignore */ fsModule);
    const self = import.meta.url;
    const root = decodeURIComponent(self.slice('file://'.length, self.lastIndexOf('/src/')));
    const data: Uint8Array = await readFile(`${root.replace(/^\/(?=[A-Za-z]:)/, '')}/public/${name}`);
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  }
  const response = await fetch(`/${name}`);
  if (!response.ok) throw new Error(`Cannot load ${name} (HTTP ${response.status})`);
  return response.arrayBuffer();
}
