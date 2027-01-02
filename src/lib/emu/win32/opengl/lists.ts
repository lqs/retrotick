/** Display lists */
import * as GL from './constants';
import type { GLState } from './state';

/** One call of a display list, with its arguments */
export type Command = () => void;
const MAX_NESTING = 64;

export class Lists {
  recording: { name: number; execute: boolean; commands: Command[] } | null = null;
  private depth = 0;
  constructor(private state: GLState) {}

  begin(name: number, mode: number): void { this.recording = { name, execute: mode === GL.COMPILE_AND_EXECUTE, commands: [] }; }
  /** Put a call into the list that is being made; whether it is to be carried out at once, too */
  add(command: Command): boolean {
    this.recording!.commands.push(command);
    return this.recording!.execute;
  }
  end(): void {
    this.state.objects.lists.set(this.recording!.name, this.recording!.commands);
    this.recording = null;
  }
  call(name: number): void {
    const commands = this.state.objects.lists.get(name);
    if (!commands || this.depth >= MAX_NESTING) return;
    this.depth++;
    try { for (const command of commands) command(); } finally { this.depth--; }
  }
}
