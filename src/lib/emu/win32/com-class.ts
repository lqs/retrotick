import type { Emulator } from '../emulator';
import { createComObject, type ComMethods } from './com-object';

const POINTER_SIZE = 4;

/** COM class whose objects share one vtable; methods find their object by `this` */
export class ComClass<T> {
  private vtable = 0;
  private readonly objects = new Map<number, T>();
  /** Addresses of deleted objects, for new ones */
  private readonly free: number[] = [];

  constructor(
    private readonly emu: Emulator, private readonly name: string,
    private readonly argCounts: number[], private readonly methods: (get: () => T) => ComMethods,
  ) {}

  create(object: T): number {
    const { emu } = this;
    let address: number;
    if (this.vtable) {
      address = this.free.pop() ?? emu.allocHeap(POINTER_SIZE);
      emu.memory.writeU32(address, this.vtable);
    } else {
      const methods = this.methods(() => this.objects.get(emu.readArg(0))!);
      address = createComObject(emu, this.name, this.argCounts.length, methods, { ...this.argCounts });
      this.vtable = emu.memory.readU32(address);
    }
    this.objects.set(address, object);
    return address;
  }

  get(address: number): T | undefined { return this.objects.get(address); }

  delete(address: number): void {
    if (this.objects.delete(address)) this.free.push(address);
  }
}

/** One object behind several interface versions: a reference count and an address for each version */
export class Identity {
  references = 1;
  readonly addresses = new Map<number, number>();
}
