import type { Emulator } from '../emulator';
import type { DosCpu } from '../machine/dos-machine';
import { FLAG_IF } from '../machine/guest-cpu';
import { handleDosInt } from './index';
import { processScancode } from './keyboard';
import { beginMouseCallback, endMouseCallback } from './mouse';
import { BIOS_BASE, BIOS_DEFAULT_IRQ0_OFF, BIOS_SEG } from './bios-rom';
import { XMS_STUB_OFF, handleXms } from './xms';

// Guest-visible entry points of the built-in BIOS and DOS services. Each is a trap;
// the work happens in JS on the state the caller has right after its INT or CALL FAR.

const ESP = 4;
const OP_INT = 0xCD;
const INT_SIZE = 2;
export const INT_STUB_SIZE = 5;

const INT_DIVIDE_ERROR = 0x00, INT_INVALID_OPCODE = 0x06, INT_DOUBLE_FAULT = 0x08;
const INT_TIMER = 0x08, INT_KEYBOARD = 0x09, INT_MOUSE_IRQ = 0x74;
const FIRST_MASTER_IRQ_VECTOR = 0x08, FIRST_SLAVE_IRQ_VECTOR = 0x70;

const KEYBOARD_HANDLER_OFF = 0xE987; // where IBM-compatible BIOSes keep INT 09h
const MOUSE_IRQ_OFF = 0x0510;
const MOUSE_RETURN_OFF = 0x0518;
const MOUSE_IRQ = 12;

function irqOfVector(vector: number): number {
  if (vector >= FIRST_MASTER_IRQ_VECTOR && vector < FIRST_MASTER_IRQ_VECTOR + 8) return vector - FIRST_MASTER_IRQ_VECTOR;
  if (vector >= FIRST_SLAVE_IRQ_VECTOR && vector < FIRST_SLAVE_IRQ_VECTOR + 8) return vector - FIRST_SLAVE_IRQ_VECTOR + 8;
  return -1;
}

/** Return to the caller of an interrupt handler: IP, CS and FLAGS come off the stack */
function popInterruptFrame(cpu: DosCpu): void {
  const ip = cpu.pop16();
  cpu.cs = cpu.pop16();
  cpu.setFlags((cpu.getFlags() & ~0xFFFF) | cpu.pop16());
  cpu.eip = cpu.segBase(cpu.cs) + ip;
}

function serveInterrupt(cpu: DosCpu, emu: Emulator, vector: number): void {
  const stubCS = cpu.cs, stubEip = cpu.eip, stubSP = cpu.reg[ESP];
  popInterruptFrame(cpu);
  const callerCS = cpu.cs, returnEip = cpu.eip;
  const isIntInstruction = cpu.mem.readU8(returnEip - INT_SIZE) === OP_INT && cpu.mem.readU8(returnEip - 1) === vector;

  if (!isIntInstruction) {
    const irq = irqOfVector(vector);
    if (irq >= 0 && cpu.pic.isInService(irq)) { cpu.pic.endOfInterrupt(irq); return; }
    if (vector === INT_DIVIDE_ERROR || vector === INT_INVALID_OPCODE || (vector >= INT_DOUBLE_FAULT && vector < 0x10)) {
      haltOnException(cpu, vector);
      return;
    }
  }

  handleDosInt(cpu, vector, emu);

  // Services that must wait step back over the INT. Resume at the stub instead, so that
  // waiting also works when the call was chained through another handler.
  if (cpu.cs === callerCS && cpu.eip === returnEip - INT_SIZE) {
    const flags = cpu.getFlags();
    cpu.reg[ESP] = stubSP;
    cpu.cs = stubCS;
    cpu.eip = stubEip;
    cpu.setFlags(flags | FLAG_IF);
    cpu.host.idle = emu._dosHalted;
  } else if (emu._dosHalted && cpu.getFlags() & FLAG_IF) cpu.host.idle = true; // as HLT
}

function haltOnException(cpu: DosCpu, vector: number): void {
  const code = [...cpu.mem.slice(cpu.eip, 8)].map(b => b.toString(16).padStart(2, '0')).join(' ');
  cpu.halted = true;
  cpu.haltReason = vector === INT_DIVIDE_ERROR ? 'Divide overflow'
    : `CPU exception ${vector} at ${cpu.cs.toString(16)}:${(cpu.eip - cpu.segBase(cpu.cs)).toString(16)} [${code}]`;
}

/** Write a trapping INT handler for `vector` at `linear` (needs INT_STUB_SIZE bytes) */
export function installInterruptStub(cpu: DosCpu, emu: Emulator, vector: number, linear: number): void {
  cpu.installTrap(linear, () => serveInterrupt(cpu, emu, vector));
}

function writeCode(cpu: DosCpu, linear: number, code: number[]): number {
  cpu.mem.copyFrom(linear, Uint8Array.from(code));
  return linear + code.length;
}

/** Install the BIOS interrupt handlers that are guest code; returns their vectors */
export function installHardwareHandlers(cpu: DosCpu, emu: Emulator): Map<number, number> {
  writeCode(cpu, BIOS_BASE + BIOS_DEFAULT_IRQ0_OFF, [
    0xFB,                               // sti
    0x1E, 0x50,                         // push ds ; push ax
    0xB8, 0x40, 0x00, 0x8E, 0xD8,       // mov ax, 40h ; mov ds, ax
    0x83, 0x06, 0x6C, 0x00, 0x01,       // add word [6Ch], 1
    0x83, 0x16, 0x6E, 0x00, 0x00,       // adc word [6Eh], 0
    0xCD, 0x1C,                         // int 1Ch
    0xB0, 0x20, 0xE6, 0x20,             // mov al, 20h ; out 20h, al
    0x58, 0x1F, 0xCF,                   // pop ax ; pop ds ; iret
  ]);

  const translate = writeCode(cpu, BIOS_BASE + KEYBOARD_HANDLER_OFF, [
    0x50,                               // push ax
    0xE4, 0x60,                         // in al, 60h
    0xB4, 0x4F, 0xF9, 0xCD, 0x15,       // mov ah, 4Fh ; stc ; int 15h
    0x73, 0x04,                         // jnc +4 — the hook consumed the key
  ]);
  const done = cpu.installTrap(translate, () => {
    processScancode(emu, cpu.getReg8(0));
    cpu.skipTrap();
  });
  writeCode(cpu, done, [0xB0, 0x20, 0xE6, 0x20, 0x58, 0xCF]); // EOI ; pop ax ; iret

  cpu.installTrap(BIOS_BASE + MOUSE_IRQ_OFF, () => {
    cpu.pic.endOfInterrupt(MOUSE_IRQ);
    if (!beginMouseCallback(emu, BIOS_SEG, MOUSE_RETURN_OFF)) popInterruptFrame(cpu);
  });
  cpu.installTrap(BIOS_BASE + MOUSE_RETURN_OFF, () => {
    endMouseCallback(emu);
    popInterruptFrame(cpu);
    if (emu.dosMouse.pendingCallbackMask) cpu.pic.raise(MOUSE_IRQ);
  });

  if (emu.dosEnableXms) {
    cpu.installTrap(BIOS_BASE + XMS_STUB_OFF, () => {
      const ip = cpu.pop16();
      cpu.cs = cpu.pop16();
      cpu.eip = cpu.segBase(cpu.cs) + ip;
      handleXms(cpu, emu);
    });
  }

  const vector = (offset: number) => ((BIOS_SEG << 16) | offset);
  return new Map([
    [INT_TIMER, vector(BIOS_DEFAULT_IRQ0_OFF)],
    [INT_KEYBOARD, vector(KEYBOARD_HANDLER_OFF)],
    [INT_MOUSE_IRQ, vector(MOUSE_IRQ_OFF)],
  ]);
}
