import type { X86Cpu as CPU } from '../backend';
import type { Emulator } from '../emulator';
import { handleInt16 } from './keyboard';
import { handleInt10, teletypeOutput } from './video';
import { handleInt21 } from './int21';
import { handleInt15, handleInt1A, handleInt2F, handleInt79, handleInt7F, handleUcdosInt3 } from './misc';
import { handleInt33 } from './mouse';
import { handleInt67 } from './ems';
import { handleInt4B } from './vds';
import { stayResident, terminateProgram } from './process';

export { handleInt21 } from './int21';
export { syncVideoMemory } from './video';

const EAX = 0, EDX = 2;

/** Handle DOS/BIOS interrupts. Returns true if handled, false if not. */
export function handleDosInt(cpu: CPU, intNum: number, emu: Emulator): boolean {
  if (emu.traceApi && intNum !== 0x08) {
    console.log(`[DOS] INT ${intNum.toString(16).padStart(2, '0')}h AH=${((cpu.getReg16(EAX) >>> 8) & 0xFF).toString(16).padStart(2, '0')}`);
  }
  switch (intNum) {
    case 0x03: // Breakpoint — UCDOS uses it as its runtime API
      return emu._dosUcdosStubSeg ? handleUcdosInt3(cpu, emu) : true;
    case 0x11: {
      // BIOS equipment list — AX = equipment word.
      // bit 1 = math coprocessor (Pentium has integrated FPU)
      // bit 2 = PS/2 mouse installed
      // bits 4-5 = 10b (initial video mode: 80x25 color)
      // bit 14 = 1 parallel printer
      const EQUIPMENT_WORD = 0x4026;
      cpu.setReg16(EAX, EQUIPMENT_WORD);
      return true;
    }
    case 0x12: // Get conventional memory size → AX = KB (640)
      cpu.setReg16(EAX, 640);
      return true;
    case 0x18: // ROM BASIC — used by 256-byte intros as a cheap exit
    case 0x19: // Bootstrap loader (reboot) — also used by intros as a 2-byte exit
      emu.halted = true;
      cpu.halted = true;
      if (emu.onReboot) {
        emu.onReboot();
      }
      return true;
    case 0x10: return handleInt10(cpu, emu);
    case 0x16: return handleInt16(cpu, emu);
    case 0x20:
      terminateProgram(cpu, emu, 0);
      return true;
    case 0x27: // Terminate and stay resident — DX = bytes to keep
      stayResident(cpu, emu, 0, Math.ceil(cpu.getReg16(EDX) / 16));
      return true;
    case 0x21: return handleInt21(cpu, emu);
    case 0x15: return handleInt15(cpu, emu);
    case 0x33: return handleInt33(cpu, emu);
    case 0x2A: // Network — not installed
      cpu.setReg8(EAX, 0); // AL=0 means not installed
      return true;
    case 0x29: { // Fast Console Output — AL = character to write to stdout.
      // Used by DOS command processors and some DOS extenders (including
      // DOS/4GW's error-print routines) that need a minimal printing path
      // that doesn't touch the DOS API state.
      const ch = cpu.reg[EAX] & 0xFF;
      teletypeOutput(cpu, emu, ch);
      return true;
    }
    case 0x1A: return handleInt1A(cpu, emu);
    case 0x2F: return handleInt2F(cpu, emu);
    case 0x4B: return handleInt4B(cpu, emu);
    case 0x25: { // Absolute Disk Read (fake — returns synthetic boot sector)
      // Some programs (KeyMaker 3.0) read the boot sector just to sniff drive
      // geometry or stash copy-protection keys. We don't have a real disk, so
      // hand them a plausible-looking FAT16 BPB and hope they're satisfied.
      // INT 25h/26h leave an extra copy of flags on the stack
      cpu.push16(cpu.getFlags() & 0xFFFF);
      const sectorCount = cpu.getReg16(1); // CX
      const startSector = cpu.getReg16(2); // DX
      const bufOff = cpu.getReg16(3); // BX
      const bufAddr = cpu.ds * 16 + bufOff;
      if (startSector === 0 && sectorCount >= 1) {
        // Return a minimal FAT16 boot sector (BPB)
        const bpb = new Uint8Array(512);
        bpb[0] = 0xEB; bpb[1] = 0x3C; bpb[2] = 0x90; // JMP short + NOP
        // OEM name
        const oem = 'MSDOS5.0';
        for (let i = 0; i < 8; i++) bpb[3 + i] = oem.charCodeAt(i);
        // BPB fields
        bpb[11] = 0x00; bpb[12] = 0x02; // bytes per sector = 512
        bpb[13] = 0x08;                  // sectors per cluster = 8
        bpb[14] = 0x01; bpb[15] = 0x00; // reserved sectors = 1
        bpb[16] = 0x02;                  // number of FATs = 2
        bpb[17] = 0x00; bpb[18] = 0x02; // root dir entries = 512
        // total sectors (small) = 0 (use large)
        bpb[19] = 0x00; bpb[20] = 0x00;
        bpb[21] = 0xF8;                  // media descriptor = hard disk
        bpb[22] = 0x00; bpb[23] = 0x01; // sectors per FAT = 256
        bpb[24] = 0x3F; bpb[25] = 0x00; // sectors per track = 63
        bpb[26] = 0xFF; bpb[27] = 0x00; // number of heads = 255
        // hidden sectors = 0
        // total sectors (large) = 1048576 (~512MB)
        bpb[32] = 0x00; bpb[33] = 0x00; bpb[34] = 0x10; bpb[35] = 0x00;
        bpb[510] = 0x55; bpb[511] = 0xAA; // boot signature
        for (let i = 0; i < 512; i++) cpu.mem.writeU8(bufAddr + i, bpb[i]);
      }
      cpu.setFlag(0x001, false); // CF=0 success
      return true;
    }
    case 0x26: { // Absolute Disk Write — return error
      cpu.push16(cpu.getFlags() & 0xFFFF);
      cpu.setFlag(0x001, true); // CF
      cpu.setReg16(EAX, 0x0002);
      return true;
    }
    case 0x67: return handleInt67(cpu, emu); // EMS (Expanded Memory)
    case 0x79: return handleInt79(cpu, emu);
    case 0x7F: return handleInt7F(cpu, emu);
    default:
      if (cpu.realMode) {
        // No custom handler — just IRET
        return true;
      }
      return false;
  }
}
