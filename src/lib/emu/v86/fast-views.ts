type TypedArray = Int8Array | Uint8Array | Uint16Array | Int32Array | Uint32Array | Float64Array;
type TypedArrayConstructor = new (buffer: ArrayBufferLike, offset: number, length: number) => TypedArray;

/**
 * v86 shows its registers and memory through proxies that make a new typed array for every access.
 * Put plain arrays in their place, renewed when the memory of the WebAssembly module has grown.
 * The arrays must be read from `cpu` each time, never kept.
 */
export function useFastViews(cpu: object): void {
  const fields = cpu as Record<string, Partial<TypedArray> | undefined>;
  const memory = (cpu as { wasm_memory: WebAssembly.Memory }).wasm_memory;
  for (const [name, proxy] of Object.entries(fields)) {
    if (!proxy || typeof proxy !== 'object' || proxy.buffer !== memory.buffer) continue;
    const { byteOffset, length } = proxy;
    if (byteOffset === undefined || length === undefined) continue; // the memory itself
    const constructor = proxy.constructor as unknown as TypedArrayConstructor;
    let view = new constructor(memory.buffer, byteOffset, length);
    Object.defineProperty(cpu, name, {
      configurable: true, enumerable: true,
      get: () => {
        if (view.byteLength === 0) view = new constructor(memory.buffer, byteOffset, length);
        return view;
      },
      set: (value: TypedArray) => { Object.defineProperty(cpu, name, { value, writable: true, configurable: true, enumerable: true }); },
    });
  }
}
