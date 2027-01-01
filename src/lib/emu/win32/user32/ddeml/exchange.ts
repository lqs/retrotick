import type { Emulator } from '../../../emulator';
import type { Thread } from '../../../thread';
import { CBF_SKIP_DISCONNECTS, XTYP_DISCONNECT, XTYPF_NOBLOCK } from './constants';

/** One DdeInitialize: a callback that takes part in conversations */
export interface Instance {
  id: number;
  emu: Emulator;
  thread: Thread | null;
  callback: number;
  flags: number;
  wide: boolean;
  lastError: number;
  /** Names registered with DdeNameService */
  services: Set<number>;
  /** Callbacks are held back, all of them or those of a conversation */
  blocked: boolean;
  /** One callback may pass, by EC_ENABLEONE */
  passes: number;
  waiting: { side: Side | null; run: () => void }[];
}

/** One end of a conversation, with a handle of its own */
export interface Side { handle: number; instance: Instance; talk: Conversation; user: number; blocked: boolean; list: number; lastError: number }
export interface Advise { item: number; format: number; noData: boolean; wantsAnswer: boolean }
export interface Conversation { client: Side; server: Side; service: number; topic: number; open: boolean; advises: Advise[] }

export interface DataObject {
  bytes: Uint8Array;
  item: number;
  format: number;
  /** The program keeps the handle when it passes it on */
  kept: boolean;
  owner: Instance;
  /** Where programs have the data in their memory, by DdeAccessData */
  places: Map<Emulator, number>;
}
export interface Transaction { side: Side; type: number; item: number; format: number; user: number; done: boolean; data: number; status: number; error: number }

const FIRST_STRING = 0xC100, FIRST_HANDLE = 0x10000;

/** What the programs of a desktop have in common for dynamic data exchange */
export class DdeExchange {
  readonly instances = new Map<number, Instance>();
  readonly sides = new Map<number, Side>();
  readonly data = new Map<number, DataObject>();
  readonly transactions = new Map<number, Transaction>();
  private strings = new Map<number, { text: string; uses: number }>();
  private nextString = FIRST_STRING;
  private nextHandle = FIRST_HANDLE;

  handle(): number { return this.nextHandle += 4; }

  // --- String handles: the same for all strings that differ only in case ---

  intern(text: string): number {
    if (!text) return 0;
    for (const [handle, known] of this.strings) if (known.text.toLowerCase() === text.toLowerCase()) { known.uses++; return handle; }
    this.strings.set(this.nextString, { text, uses: 1 });
    return this.nextString++;
  }
  text(handle: number): string | null { return this.strings.get(handle)?.text ?? null; }
  keep(handle: number): boolean {
    const known = this.strings.get(handle);
    if (known) known.uses++;
    return !!known;
  }
  release(handle: number): boolean {
    const known = this.strings.get(handle);
    if (known && !--known.uses) this.strings.delete(handle);
    return !!known;
  }

  // --- Data handles ---

  create(owner: Instance, bytes: Uint8Array, item: number, format: number, kept: boolean): number {
    const handle = this.handle();
    this.data.set(handle, { bytes, item, format, kept, owner, places: new Map() });
    return handle;
  }
  /** The bytes of an object; its owner may have changed them in its memory */
  bytes(object: DataObject): Uint8Array {
    const at = object.places.get(object.owner.emu);
    if (at !== undefined) object.bytes = object.owner.emu.memory.slice(at, object.bytes.length);
    return object.bytes;
  }
  free(handle: number): boolean {
    const object = this.data.get(handle);
    for (const [emu, at] of object?.places ?? []) emu.heapAllocSizes.delete(at);
    return this.data.delete(handle);
  }
  /** After a transaction: the system frees what the program does not keep */
  passed(handle: number): void { if (!this.data.get(handle)?.kept) this.free(handle); }

  // --- Callbacks ---

  /** Calls the callback of an instance as the last step of an API call of `emu`; `then` gets null when it did not answer in time */
  ask(emu: Emulator, side: Side | null, instance: Instance, args: number[], then: (answer: number | null) => number | undefined, timeout?: number): number | undefined {
    const held = this.isHeld(instance, side, args[0]), { emu: other, thread } = instance;
    if (!held && other === emu && (!thread || thread === emu.currentThread)) return emu.tailCall(instance.callback, args, then);
    let answer: number | null = null, timer: ReturnType<typeof setTimeout> | undefined, open = true;
    const wake = emu.parkThen(() => then(answer), emu._currentThunkStackBytes, true);
    if (!wake) return then(null);
    const finish = (result: number | null) => {
      if (!open) return;
      open = false;
      clearTimeout(timer);
      answer = result;
      wake();
    };
    this.tell(emu, side, instance, args, finish);
    if (timeout !== undefined) timer = setTimeout(() => finish(null), timeout);
    return undefined;
  }

  /** Has the callback of an instance called when its thread looks for messages */
  tell(emu: Emulator, side: Side | null, instance: Instance, args: number[], answered: (answer: number | null) => void = () => {}): void {
    const run = () => {
      const { emu: other } = instance, thread = instance.thread ?? other.threads[0];
      if (!this.instances.has(instance.id) || !thread) { answered(null); return; }
      if (other !== emu) { emu.session.call(emu, other, thread, instance.callback, args, answered); return; }
      setTimeout(() => other.receiveSent(thread, { wndProc: instance.callback, args, reply: answered }), 0);
    };
    if (this.isHeld(instance, side, args[0])) instance.waiting.push({ side, run }); else run();
  }

  private isHeld(instance: Instance, side: Side | null, type: number): boolean {
    if (type & XTYPF_NOBLOCK || !(instance.blocked || side?.blocked)) return false;
    if (!instance.passes) return true;
    instance.passes--;
    return false;
  }
  /** Runs what was held back and may go on now; `side` limits it to a conversation */
  resume(instance: Instance, side: Side | null, count = Infinity): void {
    const ready = instance.waiting.filter(entry => !side || entry.side === side).slice(0, count);
    instance.waiting = instance.waiting.filter(entry => !ready.includes(entry));
    for (const { run } of ready) run();
  }

  /** The program has ended */
  remove(emu: Emulator): void {
    for (const instance of [...this.instances.values()]) if (instance.emu === emu) this.end(emu, instance);
  }
  end(emu: Emulator, instance: Instance): void {
    for (const side of [...this.sides.values()]) if (side.instance === instance) this.hangUp(emu, side);
    for (const [handle, object] of [...this.data]) if (object.owner === instance) this.free(handle);
    for (const service of instance.services) this.release(service);
    this.instances.delete(instance.id);
    for (const { run } of instance.waiting.splice(0)) run(); // answers that there is none
  }

  other(side: Side): Side { return side.talk.client === side ? side.talk.server : side.talk.client; }

  /** Ends a conversation; the partner is told */
  hangUp(emu: Emulator, side: Side): void {
    const { talk } = side, partner = this.other(side), wasOpen = talk.open;
    this.sides.delete(side.handle);
    talk.open = false;
    talk.advises.length = 0;
    for (const [id, { side: owner }] of [...this.transactions]) if (owner === side) this.transactions.delete(id);
    const { instance } = partner;
    if (wasOpen && !(instance.flags & CBF_SKIP_DISCONNECTS)) {
      this.tell(emu, partner, instance, [XTYP_DISCONNECT, 0, partner.handle, 0, 0, 0, 0, instance === side.instance ? 1 : 0]);
    }
  }
}
