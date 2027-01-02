import { AtomTable } from './atom-table';
import type { Emulator } from './emulator';
import type { Thread } from './thread';
import { DdeExchange } from './win32/user32/ddeml/exchange';
import type { WindowInfo } from './win32/user32/types';

/** Window handles are different in every program: each takes its own part of this range, except the first one */
const HANDLES_START = 0x08000000, HANDLES_PER_PROGRAM = 0x00400000, HANDLE_RANGES = 32;
const FIRST_MESSAGE = 0xC000;

/** Memory with a name that programs share. Each has it in its own memory; the changes go through `data`. */
export interface SharedSection {
  name: string;
  data: Uint8Array;
  views: Map<Emulator, { address: number; /** What the program had there when it was last compared */ seen: Uint8Array }>;
}

/**
 * What the programs on one desktop have in common: windows, messages, and objects with names.
 * Every program runs on a machine of its own, and they take turns.
 */
export class Session {
  private programs = new Map<Emulator, number>();
  private sections = new Map<string, SharedSection>();
  private messages: string[] = [];
  /** Messages sent to a program that has not answered yet */
  private unanswered = new Map<Emulator, Set<() => void>>();

  readonly dde = new DdeExchange();
  /** The global atoms */
  readonly atoms = new AtomTable();

  /** A program for 32-bit Windows starts */
  add(emu: Emulator): void {
    if (this.programs.has(emu)) return;
    const taken = new Set(this.programs.values());
    let range = 0;
    while (taken.has(range) && range < HANDLE_RANGES) range++;
    this.programs.set(emu, range);
    if (range) emu.handles.startAt(HANDLES_START + (range - 1) * HANDLES_PER_PROGRAM);
  }

  /** The program has ended */
  remove(emu: Emulator): void {
    this.dde.remove(emu);
    if (!this.programs.delete(emu)) return;
    for (const [name, { views }] of this.sections) {
      views.delete(emu);
      if (!views.size) this.sections.delete(name);
    }
    for (const giveUp of this.unanswered.get(emu) ?? []) giveUp();
    this.unanswered.delete(emu);
    this.objectsChanged();
  }

  others(emu: Emulator): Emulator[] { return [...this.programs.keys()].filter(other => other !== emu); }

  /** All programs, `emu` first */
  all(emu: Emulator): Emulator[] { return [emu, ...this.others(emu)]; }

  // --- Windows and messages ---

  /** A window of another program */
  foreignWindow(emu: Emulator, hwnd: number): { emu: Emulator; wnd: WindowInfo } | null {
    if (!hwnd) return null;
    for (const other of this.others(emu)) {
      if (other.isNE || other.handles.getType(hwnd) !== 'window') continue;
      return { emu: other, wnd: other.handles.get<WindowInfo>(hwnd)! };
    }
    return null;
  }

  /** The number of a message with a name */
  messageNumber(name: string): number {
    const at = this.messages.findIndex(known => known.toLowerCase() === name.toLowerCase());
    return FIRST_MESSAGE + (at < 0 ? this.messages.push(name) - 1 : at);
  }
  messageName(number: number): string | undefined { return this.messages[number - FIRST_MESSAGE]; }

  /** Put a message in the queue of another program */
  post(from: Emulator, to: Emulator, hwnd: number, message: number, wParam: number, lParam: number): void {
    this.exchange(from);
    this.later(to, () => to.postMessage(hwnd, message, wParam, lParam));
  }

  /** Let another program call the procedure of one of its windows; `answered` gets null when it ended before */
  send(from: Emulator, to: Emulator, wnd: WindowInfo, args: [number, number, number, number], answered: (result: number | null) => void): () => void {
    return this.call(from, to, to.threads.find(({ id }) => id === wnd.ownerThreadId), wnd.wndProc || to._builtinWndProcW, args, answered);
  }

  /** Let a thread of another program, the first one by default, call any of its functions, as `send` does */
  call(from: Emulator, to: Emulator, receiver: Thread | undefined, wndProc: number, args: number[], answered: (result: number | null) => void): () => void {
    this.exchange(from);
    let open = true;
    const waiting = this.unanswered.get(to) ?? new Set();
    this.unanswered.set(to, waiting);
    const answer = (result: number | null) => {
      if (!open) return;
      open = false;
      waiting.delete(giveUp);
      if (result !== null) this.exchange(to);
      setTimeout(() => { if (this.programs.has(from)) answered(result); }, 0);
    };
    const giveUp = () => answer(null);
    waiting.add(giveUp);
    this.later(to, () => {
      if (!open) return;
      const thread: Thread | undefined = receiver ?? to.threads[0];
      if (thread) to.receiveSent(thread, { wndProc, args, reply: answer }); else giveUp();
    });
    return giveUp;
  }

  /** Not on top of what the other program is doing */
  private later(emu: Emulator, action: () => void): void {
    setTimeout(() => { if (this.programs.has(emu) && !emu.halted) action(); }, 0);
  }

  // --- Objects with names ---

  /** Events, mutexes and semaphores */
  findNamed<T extends { name?: string }>(emu: Emulator, types: string[], name: string): { type: string; object: T } | null {
    for (const program of this.all(emu)) {
      for (const type of types) {
        const found = program.handles.findByType<T>(type).find(([, object]) => object.name === name);
        if (found) return { type, object: found[1] };
      }
    }
    return null;
  }

  /** Something that programs may wait for has changed */
  objectsChanged(): void {
    for (const program of [...this.programs.keys()]) setTimeout(() => { if (this.programs.has(program)) program._waitObjectsChanged?.(); }, 0);
  }

  section(name: string): SharedSection | undefined { return this.sections.get(name); }

  /** Share what is at `address`, or put there what others share under the name */
  mapSection(emu: Emulator, name: string, address: number, size: number): void {
    let section = this.sections.get(name);
    size = Math.ceil(size / 4) * 4;
    if (section) {
      for (const other of section.views.keys()) this.exchangeSection(other, section);
      emu.memory.copyFrom(address, section.data);
    }
    else this.sections.set(name, section = { name, data: emu.memory.slice(address, size), views: new Map() });
    section.views.set(emu, { address, seen: section.data.slice() });
  }

  /**
   * Pass on what `emu` has changed in shared memory and give it what the others have changed.
   * To be called where a program may have waited for others, or lets them go on.
   */
  exchange(emu: Emulator): void {
    for (const section of this.sections.values()) if (section.views.size > 1) this.exchangeSection(emu, section);
  }

  private exchangeSection(emu: Emulator, { data, views }: SharedSection): void {
    const view = views.get(emu);
    if (!view) return;
    const own = emu.memory.slice(view.address, data.length), { seen } = view;
    let given = false;
    const words = (bytes: Uint8Array) => new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length >> 2);
    const ownWords = words(own), seenWords = words(seen), sharedWords = words(data);
    for (let i = 0; i < ownWords.length; i++) {
      if (ownWords[i] === sharedWords[i] && seenWords[i] === sharedWords[i]) continue;
      for (let at = i * 4; at < i * 4 + 4; at++) {
        if (own[at] !== seen[at]) data[at] = own[at];
        else if (own[at] !== data[at]) { own[at] = data[at]; given = true; }
        seen[at] = data[at];
      }
    }
    if (given) emu.memory.copyFrom(view.address, own);
  }
}
