import { toFarPointer } from './far-pointer';
import type { X86Cpu as CPU } from '../backend';
import type { Emulator } from '../emulator';
import { dosResolvePath, isDosValidDrive, DOS_LASTDRIVE } from './path';
import { hasConsoleKey, readConsoleKey, readConsoleLine, waitForInterrupt } from './console-input';
import { teletypeOutput } from './video';
import { execProgram, stayResident, terminateProgram } from './process';
import {
  ERROR_NOT_ENOUGH_MEMORY, OWNER_FREE, allocateMemory, largestFreeBlock, resizeMemory, setMemoryOwner,
} from './mcb';
import {
  dosSetDTA, dosGetDTA,
  dosCreateFile, dosOpenFile, dosCloseFile, dosReadFile, dosWriteFile,
  dosDeleteFile, dosSeekFile, dosFileAttributes, dosIoctl,
  dosDupHandle, dosForceDupHandle,
  dosFindFirst, dosFindNext,
  dosRenameFile, dosFileDateTime,
  dosMkdir, dosRmdir,
  dosCreateTempFile, dosCreateNewFile,
  dosLockFile, dosSetHandleCount, dosFlushBuffer, dosExtendedOpen,
} from './file';

const EAX = 0, ECX = 1, EDX = 2, EBX = 3, ESI = 6, EDI = 7;
const CF = 0x001;
const ZF = 0x040;
/** Empty lead byte table, in the DOS area between the interrupt stubs and the first memory block */
const DBCS_TABLE = 0x05F0;
/** Longest path TRUENAME returns, with its terminator */
const MAX_PATH = 128;


/** Handle INT 21h (DOS services). Exported for use by Win16 DOS3Call. */
export function handleInt21(cpu: CPU, emu: Emulator): boolean {
  const ah = (cpu.reg[EAX] >> 8) & 0xFF;
  const al = cpu.reg[EAX] & 0xFF;
  switch (ah) {
    case 0x00: // Old-style terminate (same as INT 20h)
      terminateProgram(cpu, emu, 0);
      break;

    case 0x01: // Read character with echo (blocking)
    case 0x07: // Direct char input without echo (blocking, no Ctrl-C check)
    case 0x08: { // Char input without echo (blocking, Ctrl-C check)
      const key = readConsoleKey(emu);
      if (key === undefined) { waitForInterrupt(cpu, emu); break; }
      cpu.setReg8(EAX, key);
      if (ah === 0x01 && key !== 0) teletypeOutput(cpu, emu, key);
      break;
    }

    case 0x02: { // Write character to stdout
      const ch = cpu.reg[EDX] & 0xFF;
      teletypeOutput(cpu, emu, ch);
      break;
    }

    case 0x06: { // Direct console I/O
      const dl = cpu.reg[EDX] & 0xFF;
      if (dl === 0xFF) {
        const key = readConsoleKey(emu);
        cpu.setReg8(EAX, key ?? 0);
        cpu.setFlag(ZF, key === undefined);
      } else {
        // Output
        teletypeOutput(cpu, emu, dl);
      }
      break;
    }

    case 0x09: { // Write '$'-terminated string (DS:DX)
      const dsBase = cpu.segBase(cpu.ds);
      const dx = cpu.getReg16(EDX);
      let addr = dsBase + dx;
      for (let i = 0; i < 65536; i++) {
        const ch = cpu.mem.readU8(addr);
        if (ch === 0x24) break; // '$'
        teletypeOutput(cpu, emu, ch);
        addr++;
      }
      break;
    }

    case 0x0A: { // Buffered input (DS:DX → max length, actual length, characters, CR)
      const buffer = cpu.segBase(cpu.ds) + cpu.getReg16(EDX);
      const capacity = cpu.mem.readU8(buffer);
      if (capacity === 0) break;
      const line = readConsoleLine(cpu, emu, capacity - 1);
      if (!line) { waitForInterrupt(cpu, emu); break; }
      cpu.mem.writeU8(buffer + 1, line.length);
      cpu.mem.copyFrom(buffer + 2, Uint8Array.from([...line, 0x0D]));
      break;
    }

    case 0x0B: // Check stdin status → AL=0xFF if char available, 0x00 if not
      cpu.setReg8(EAX, hasConsoleKey(emu) ? 0xFF : 0x00);
      break;

    case 0x0E: { // Select default drive (DL=drive number 0=A,1=B,2=C...)
      const dl = cpu.reg[EDX] & 0xFF;
      // Only change drive if valid — programs detect invalid drives by reading
      // back with AH=19h and seeing the drive didn't change
      if (isDosValidDrive(dl)) {
        emu.currentDrive = String.fromCharCode(0x41 + dl);
      }
      cpu.setReg8(EAX, DOS_LASTDRIVE); // AL = number of logical drives (LASTDRIVE=E → 5)
      break;
    }

    case 0x19: { // Get current drive → AL=drive number
      const driveCode = emu.currentDrive.charCodeAt(0) - 0x41;
      cpu.setReg8(EAX, driveCode);
      break;
    }

    case 0x1A: // Set DTA address (DS:DX)
      dosSetDTA(cpu, emu);
      break;

    case 0x1C: { // Get drive info (DL=drive, 0=default)
      const dl1c = cpu.reg[EDX] & 0xFF;
      const driveIdx1c = dl1c === 0 ? (emu.currentDrive.charCodeAt(0) - 0x41) : (dl1c - 1);
      if (!isDosValidDrive(driveIdx1c)) {
        cpu.setReg8(EAX, 0xFF); // AL=0xFF → invalid drive
        break;
      }
      // Return: AL=sectors/cluster, CX=bytes/sector, DX=total clusters, DS:BX→media ID byte
      cpu.setReg8(EAX, 8);       // 8 sectors per cluster
      cpu.setReg16(ECX, 512);    // 512 bytes per sector
      cpu.setReg16(EDX, 65535);  // total clusters
      break;
    }

    case 0x25: { // Set interrupt vector (AL=int, DS:DX=handler)
      const intNo = al;
      const handler = (cpu.getReg16(EDX)) | (cpu.ds << 16);
      emu._dosIntVectors.set(intNo, handler);
      // Also update the real IVT in memory so programs that read it directly
      // (e.g. CALL FAR through IVT) get the correct vector
      if (!emu.isNE) emu.memory.writeU32(intNo * 4, handler >>> 0);
      cpu.setFlag(CF, false);
      break;
    }

    case 0x2A: { // Get date → CX=year, DH=month, DL=day, AL=day of week
      const now = new Date();
      cpu.setReg16(ECX, now.getFullYear());
      cpu.setReg16(EDX, ((now.getMonth() + 1) << 8) | now.getDate());
      cpu.setReg8(EAX, now.getDay());
      break;
    }

    case 0x2C: { // Get time → CH=hour, CL=min, DH=sec, DL=1/100sec
      const now = new Date();
      cpu.setReg16(ECX, (now.getHours() << 8) | now.getMinutes());
      cpu.setReg16(EDX, (now.getSeconds() << 8) | Math.floor(now.getMilliseconds() / 10));
      break;
    }

    case 0x2F: // Get DTA → ES:BX
      dosGetDTA(cpu, emu);
      break;

    case 0x30: { // Get DOS version → AL=major, AH=minor
      // AL on entry: 0=standard, 1=get true version
      const DOS_MAJOR = 5;
      const DOS_MINOR = 0;
      cpu.setReg16(EAX, (DOS_MINOR << 8) | DOS_MAJOR); // AL=major, AH=minor
      cpu.setReg16(EBX, 0x0000); // BH=version flag, BL=OEM serial
      cpu.setReg16(ECX, 0x0000);
      cpu.setFlag(CF, false);
      break;
    }

    case 0x33: // Get/set Ctrl-C check state
      if (al === 0x00) cpu.setReg8(2 /* DL */, 0); // DL=0 OFF
      break;

    case 0x35: { // Get interrupt vector (AL=int) → ES:BX
      const vec = emu.isNE
        ? emu._dosIntVectors.get(al) || 0
        : cpu.mem.readU32(al * 4);
      cpu.setReg16(EBX, vec & 0xFFFF);
      cpu.es = (vec >>> 16) & 0xFFFF;
      cpu.setFlag(CF, false);
      break;
    }

    case 0x36: { // Get free disk space (DL=drive, 0=default)
      const dl36 = cpu.reg[EDX] & 0xFF;
      const driveIdx36 = dl36 === 0 ? (emu.currentDrive.charCodeAt(0) - 0x41) : (dl36 - 1);
      if (!isDosValidDrive(driveIdx36)) {
        cpu.setReg16(EAX, 0xFFFF); // AX=0xFFFF → invalid drive
        break;
      }
      // AX=sectors/cluster, BX=available clusters, CX=bytes/sector, DX=total clusters
      cpu.setReg16(EAX, 8);       // 8 sectors per cluster
      cpu.setReg16(EBX, 32768);   // ~128MB free
      cpu.setReg16(ECX, 512);     // 512 bytes per sector
      cpu.setReg16(EDX, 65535);   // total clusters
      cpu.setFlag(CF, false);
      break;
    }

    case 0x3B: { // Change current directory (DS:DX=path)
      const dsBase = cpu.segBase(cpu.ds);
      const dx = cpu.getReg16(EDX);
      let path = '';
      for (let i = 0; i < 128; i++) {
        const ch = cpu.mem.readU8(dsBase + dx + i);
        if (ch === 0) break;
        path += String.fromCharCode(ch);
      }
      // Real DOS rejects wildcards in CHDIR — return "path not found"
      if (path.includes('*') || path.includes('?')) {
        console.log(`[DOS] CHDIR "${path}" -> REJECTED (wildcards)`);
        cpu.setFlag(CF, true);
        cpu.setReg16(EAX, 3); // path not found
        break;
      }
      const resolved = dosResolvePath(emu, path);
      const drive = resolved[0];
      console.log(`[DOS] CHDIR "${path}" -> "${resolved}"`);
      emu.currentDirs.set(drive, resolved);
      cpu.setFlag(CF, false);
      break;
    }

    case 0x3C: // Create file (CX=attributes, DS:DX=filename)
      dosCreateFile(cpu, emu);
      break;

    case 0x3D: // Open file (AL=mode, DS:DX=filename)
      dosOpenFile(cpu, emu);
      break;

    case 0x3E: // Close file
      dosCloseFile(cpu, emu);
      break;

    case 0x3F: // Read file (BX=handle, CX=count, DS:DX=buffer)
      dosReadFile(cpu, emu);
      break;

    case 0x42: // Seek file (BX=handle, AL=origin, CX:DX=offset)
      dosSeekFile(cpu, emu);
      break;

    case 0x43: // Get/Set file attributes
      dosFileAttributes(cpu, emu);
      break;

    case 0x47: { // Get current directory (DL=drive, DS:SI → 64-byte buffer)
      const dsBase = cpu.segBase(cpu.ds);
      const si = cpu.getReg16(ESI);
      const dl = cpu.reg[EDX] & 0xFF;
      const driveLetter = dl === 0 ? emu.currentDrive : String.fromCharCode(0x40 + dl);
      const curDir = emu.currentDirs.get(driveLetter) || (driveLetter + ':\\');
      // DOS convention: return path without drive letter and without leading backslash
      // e.g. "C:\WINDOWS\SYSTEM32" → "WINDOWS\SYSTEM32", "C:\" → ""
      let dirStr = curDir.length > 3 ? curDir.substring(3) : '';
      console.log(`[DOS] GetCurDir drive=${driveLetter} curDir="${curDir}" -> "${dirStr}"`);
      for (let i = 0; i < dirStr.length && i < 63; i++) {
        cpu.mem.writeU8(dsBase + si + i, dirStr.charCodeAt(i));
      }
      cpu.mem.writeU8(dsBase + si + Math.min(dirStr.length, 63), 0);
      cpu.setFlag(CF, false);
      break;
    }

    case 0x52: { // Get List of Lists → ES:BX
      // Build LoL structure if not already done
      if (!emu._dosLoLAddr) {
        buildDosLoL(cpu, emu);
      }
      const lolAddr = emu._dosLoLAddr!;
      const lol = toFarPointer(emu, lolAddr);
      cpu.es = lol.segment;
      cpu.setReg16(EBX, lol.offset);
      break;
    }

    case 0x4E: // FindFirst (CX=attributes, DS:DX=filespec)
      dosFindFirst(cpu, emu);
      break;

    case 0x4F: // FindNext
      dosFindNext(cpu, emu);
      break;

    case 0x40: // Write to file handle (BX=handle, CX=count, DS:DX=buffer)
      dosWriteFile(cpu, emu);
      break;

    case 0x44: // IOCTL
      dosIoctl(cpu, emu);
      break;

    case 0x48: { // Allocate memory (BX=paragraphs)
      const segment = allocateMemory(emu, cpu.getReg16(EBX), emu._dosPSP || emu._dosLoadSegment);
      cpu.setFlag(CF, segment === 0);
      cpu.setReg16(EAX, segment || ERROR_NOT_ENOUGH_MEMORY);
      if (!segment) cpu.setReg16(EBX, largestFreeBlock(emu).size);
      break;
    }

    case 0x49: // Free memory (ES=segment of block)
      setMemoryOwner(emu, cpu.es, OWNER_FREE);
      cpu.setFlag(CF, false);
      break;

    case 0x4A: { // Resize memory block (ES=segment, BX=new size in paragraphs)
      const { error, largest } = resizeMemory(emu, cpu.es, cpu.getReg16(EBX));
      cpu.setFlag(CF, error !== 0);
      if (!error) break;
      cpu.setReg16(EAX, error);
      cpu.setReg16(EBX, largest);
      break;
    }

    case 0x4C: // Terminate with return code
      terminateProgram(cpu, emu, al);
      break;

    case 0x50: { // Set PSP segment
      emu._dosPSP = cpu.getReg16(EBX);
      break;
    }

    case 0x51: case 0x62: { // Get PSP segment → BX
      cpu.setReg16(EBX, emu._dosPSP || emu._dosLoadSegment || 0);
      break;
    }

    case 0x66: { // Get/Set global code page
      if (al === 0x01) {
        // Get: BX = active code page, DX = system code page
        cpu.setReg16(EBX, 437); // US English
        cpu.setReg16(EDX, 437);
        cpu.setFlag(CF, false);
      } else {
        cpu.setFlag(CF, false); // Set — just succeed
      }
      break;
    }

    case 0x65: { // Get Extended Country Information
      if (al === 0x02 || al === 0x06) {
        // AL=02: Get uppercase table, AL=06: Get collating table
        // Write a minimal info block at ES:DI
        const esBase = cpu.segBase(cpu.es);
        const di = cpu.getReg16(EDI);
        const addr = esBase + di;
        cpu.mem.writeU8(addr, al); // info ID
        // Write a pointer to a 256-byte identity map
        // Allocate a small area for the table
        const tblAddr = emu.allocHeap(258);
        cpu.mem.writeU16(tblAddr, 256); // table size
        for (let j = 0; j < 256; j++) cpu.mem.writeU8(tblAddr + 2 + j, j);
        // Write far pointer to table (offset:segment)
        const table = toFarPointer(emu, tblAddr);
        cpu.mem.writeU16(addr + 1, table.offset);
        cpu.mem.writeU16(addr + 3, table.segment);
        cpu.setReg16(ECX, 5);
        cpu.setFlag(CF, false);
      } else {
        cpu.setFlag(CF, true);
        cpu.setReg16(EAX, 1);
      }
      break;
    }

    case 0x71:
      // Windows 95 Long Filename (LFN) API — not supported
      cpu.setFlag(CF, true);
      cpu.setReg16(EAX, 0x7100); // function not supported
      break;

    case 0x60: { // Canonicalize path (DS:SI) into the buffer at ES:DI
      const path = dosResolvePath(emu, cpu.mem.readCString(cpu.segBase(cpu.ds) + cpu.getReg16(ESI)).trim());
      const text = Uint8Array.from(`${path.slice(0, MAX_PATH - 1)}\0`, c => c.charCodeAt(0));
      cpu.mem.copyFrom(cpu.segBase(cpu.es) + cpu.getReg16(EDI), text);
      cpu.setFlag(CF, false);
      break;
    }

    case 0x63: { // Get Lead Byte Table (DBCS)
      // DS:SI → empty DBCS lead byte table (just a terminating 0x0000)
      const tblLinear = emu.isNE ? emu.allocHeap(2) : DBCS_TABLE;
      cpu.mem.writeU16(tblLinear, 0); // empty table = 0x0000 terminator
      const table = toFarPointer(emu, tblLinear);
      cpu.ds = table.segment;
      cpu.setReg16(ESI, table.offset);
      cpu.setFlag(CF, false);
      break;
    }

    case 0x29: { // Parse Filename into FCB
      const flags = cpu.getReg8(EAX); // AL = parsing flags
      let si = cpu.segBase(cpu.ds) + cpu.getReg16(ESI);
      const di = cpu.segBase(cpu.es) + cpu.getReg16(EDI);
      const mem = cpu.mem;

      // Skip leading separators if bit 0 set
      if (flags & 1) {
        while (si < mem.length) {
          const ch = mem.readU8(si);
          if (ch === 0x20 || ch === 0x09) { si++; } // space/tab
          else break;
        }
      }

      // Initialize FCB: drive=0, filename=spaces, extension=spaces
      mem.writeU8(di, 0); // drive
      for (let i = 1; i <= 8; i++) mem.writeU8(di + i, 0x20); // filename
      for (let i = 9; i <= 11; i++) mem.writeU8(di + i, 0x20); // extension

      let hasWild = false;
      let pos = si;

      // Check for drive letter
      if (pos + 1 < mem.length && mem.readU8(pos + 1) === 0x3A) { // ':'
        const drv = mem.readU8(pos);
        const drvNum = (drv >= 0x61 ? drv - 0x60 : drv >= 0x41 ? drv - 0x40 : 0);
        mem.writeU8(di, drvNum);
        pos += 2;
      }

      // Parse filename (up to 8 chars)
      let fnIdx = 0;
      while (pos < mem.length && fnIdx < 8) {
        const ch = mem.readU8(pos);
        if (ch === 0 || ch === 0x0D || ch === 0x20 || ch === 0x09 || ch === 0x2E || ch === 0x2F || ch === 0x5C) break;
        if (ch === 0x2A) { // '*' — fill rest with '?'
          hasWild = true;
          for (; fnIdx < 8; fnIdx++) mem.writeU8(di + 1 + fnIdx, 0x3F);
          pos++;
          break;
        }
        if (ch === 0x3F) hasWild = true;
        mem.writeU8(di + 1 + fnIdx, ch >= 0x61 && ch <= 0x7A ? ch - 0x20 : ch);
        fnIdx++;
        pos++;
      }

      // Parse extension if '.' present
      if (pos < mem.length && mem.readU8(pos) === 0x2E) {
        pos++; // skip '.'
        let extIdx = 0;
        while (pos < mem.length && extIdx < 3) {
          const ch = mem.readU8(pos);
          if (ch === 0 || ch === 0x0D || ch === 0x20 || ch === 0x09 || ch === 0x2F || ch === 0x5C) break;
          if (ch === 0x2A) {
            hasWild = true;
            for (; extIdx < 3; extIdx++) mem.writeU8(di + 9 + extIdx, 0x3F);
            pos++;
            break;
          }
          if (ch === 0x3F) hasWild = true;
          mem.writeU8(di + 9 + extIdx, ch >= 0x61 && ch <= 0x7A ? ch - 0x20 : ch);
          extIdx++;
          pos++;
        }
      }

      // Update DS:SI to point past parsed name
      cpu.setReg16(ESI, pos & 0xFFFF);
      // AL = 0 (no wildcards), 1 (wildcards found)
      cpu.setReg8(EAX, hasWild ? 1 : 0);
      break;
    }

    case 0x03: // Auxiliary input (AUX/COM1) — return null
      cpu.setReg8(EAX, 0);
      break;

    case 0x04: // Auxiliary output (AUX/COM1) — ignore
    case 0x05: // Printer output (PRN/LPT1) — ignore
      break;

    case 0x0C: { // Clear keyboard buffer, invoke keyboard function
      // Also clear BDA keyboard buffer
      const BDA_0C = 0x400;
      const bdaTail = cpu.mem.readU16(BDA_0C + 0x1C);
      cpu.mem.writeU16(BDA_0C + 0x1A, bdaTail); // head = tail → empty
      const subFunc = al;
      if (subFunc === 0x01 || subFunc === 0x06 || subFunc === 0x07 || subFunc === 0x08 || subFunc === 0x0A) {
        // Re-dispatch with AH=subfunc
        cpu.reg[EAX] = (cpu.reg[EAX] & 0xFFFF00FF) | (subFunc << 8);
        return handleInt21(cpu, emu);
      }
      break;
    }

    case 0x0D: // Disk reset — flush all buffers, succeed silently
      break;

    case 0x0F: // Open file using FCB — return AL=FF (fail)
    case 0x10: // Close file using FCB — return AL=FF
    case 0x11: // Search first using FCB — return AL=FF (not found)
    case 0x12: // Search next using FCB — return AL=FF (not found)
    case 0x14: // Sequential read using FCB — return AL=01 (EOF)
    case 0x15: // Sequential write using FCB — return AL=01
    case 0x16: // Create file using FCB — return AL=FF (fail)
    case 0x21: // Random read using FCB — return AL=01
    case 0x22: // Random write using FCB — return AL=01
    case 0x27: // Random block read using FCB — CX=0, AL=01
    case 0x28: // Random block write using FCB — CX=0, AL=01
      // FCB functions: stub as failure — FCBs are legacy DOS 1.x API
      cpu.setReg8(EAX, ah === 0x14 || ah === 0x15 || ah === 0x21 || ah === 0x22 || ah === 0x27 || ah === 0x28 ? 0x01 : 0xFF);
      if (ah === 0x27 || ah === 0x28) cpu.setReg16(ECX, 0);
      break;

    case 0x13: { // Delete file using FCB — return AL=FF (fail)
      cpu.setReg8(EAX, 0xFF);
      break;
    }

    case 0x17: { // Rename file using FCB — return AL=FF (fail)
      cpu.setReg8(EAX, 0xFF);
      break;
    }

    case 0x1B: { // Get allocation table info for default drive
      // AL=sectors/cluster, CX=bytes/sector, DX=total clusters, DS:BX→media ID
      cpu.setReg8(EAX, 8);       // 8 sectors per cluster
      cpu.setReg16(ECX, 512);    // 512 bytes per sector
      cpu.setReg16(EDX, 65535);  // total clusters
      break;
    }

    case 0x23: { // Get file size using FCB — return AL=FF (fail)
      cpu.setReg8(EAX, 0xFF);
      break;
    }

    case 0x24: // Set relative record field for FCB — no-op
      break;

    case 0x26: // Create new PSP at segment in DX — minimal stub
      break;

    case 0x2B: // Set date (CX=year, DH=month, DL=day) — accept silently
      cpu.setReg8(EAX, 0); // AL=0 = success
      break;

    case 0x2D: // Set time (CH=hour, CL=min, DH=sec, DL=1/100) — accept silently
      cpu.setReg8(EAX, 0); // AL=0 = success
      break;

    case 0x2E: // Set/reset verify switch (AL=0 off, AL=1 on)
      emu._dosVerifyFlag = !!(al & 1);
      break;

    case 0x31: // Terminate and stay resident (AL=return code, DX=paragraphs to keep)
      stayResident(cpu, emu, al, cpu.getReg16(EDX));
      break;

    case 0x34: { // Get address of InDOS flag → ES:BX
      // Allocate a single byte for the InDOS flag if not done
      if (!emu._dosInDOSAddr) {
        emu._dosInDOSAddr = emu.allocHeap(2);
        emu.memory.writeU8(emu._dosInDOSAddr, 0);
      }
      const inDos = toFarPointer(emu, emu._dosInDOSAddr);
      cpu.es = inDos.segment;
      cpu.setReg16(EBX, inDos.offset);
      break;
    }

    case 0x37: // Get/set switch character (undocumented)
      if (al === 0x00) {
        cpu.setReg8(2 /* DL */, 0x2F); // '/' is the switch char
        cpu.setReg8(EAX, 0); // AL=0 success
      } else {
        cpu.setReg8(EAX, 0);
      }
      break;

    case 0x38: { // Get/set country-dependent information
      if (al === 0x00 || (al !== 0xFF && (cpu.reg[EDX] & 0xFFFF) !== 0xFFFF)) {
        // Get country info → DS:DX buffer (34 bytes)
        const dsBase = cpu.segBase(cpu.ds);
        const bufAddr = dsBase + cpu.getReg16(EDX);
        // Zero 34 bytes
        for (let i = 0; i < 34; i++) cpu.mem.writeU8(bufAddr + i, 0);
        const DATE_FORMAT_USA = 0;
        cpu.mem.writeU16(bufAddr + 0, DATE_FORMAT_USA);
        // Currency symbol at offset 2 (5 bytes ASCIIZ)
        cpu.mem.writeU8(bufAddr + 2, 0x24); // '$'
        cpu.mem.writeU8(bufAddr + 3, 0);
        // Thousands separator at offset 7 (2 bytes ASCIIZ)
        cpu.mem.writeU8(bufAddr + 7, 0x2C); // ','
        cpu.mem.writeU8(bufAddr + 8, 0);
        // Decimal separator at offset 9 (2 bytes ASCIIZ)
        cpu.mem.writeU8(bufAddr + 9, 0x2E); // '.'
        cpu.mem.writeU8(bufAddr + 10, 0);
        // Date separator at offset 11
        cpu.mem.writeU8(bufAddr + 11, 0x2D); // '-'
        cpu.mem.writeU8(bufAddr + 12, 0);
        // Time separator at offset 13
        cpu.mem.writeU8(bufAddr + 13, 0x3A); // ':'
        cpu.mem.writeU8(bufAddr + 14, 0);
        // Currency format at offset 15
        cpu.mem.writeU8(bufAddr + 15, 0); // currency symbol precedes, no space
        // Digits after decimal in currency at offset 16
        cpu.mem.writeU8(bufAddr + 16, 2);
        // Time format at offset 17 (0=12h, 1=24h)
        cpu.mem.writeU8(bufAddr + 17, 0);
        cpu.setReg16(EBX, 1); // BX = country code (1 = USA)
        cpu.setFlag(CF, false);
      } else {
        // Set country — just succeed
        cpu.setFlag(CF, false);
      }
      break;
    }

    case 0x39: // Create subdirectory (mkdir) DS:DX=path
      dosMkdir(cpu, emu);
      break;

    case 0x3A: // Remove subdirectory (rmdir) DS:DX=path
      dosRmdir(cpu, emu);
      break;

    case 0x41: // Delete file (DS:DX=filename)
      dosDeleteFile(cpu, emu);
      break;

    case 0x45: // Duplicate file handle (BX=handle) → AX=new handle
      dosDupHandle(cpu, emu);
      break;

    case 0x46: // Force duplicate handle (BX=src, CX=dst)
      dosForceDupHandle(cpu, emu);
      break;

    case 0x4B: // EXEC — Load and Execute Program
      execProgram(cpu, emu);
      break;

    case 0x4D: // Get return code of sub-process → AX=return code
      cpu.setReg16(EAX, emu._dosExitCode);
      break;

    case 0x54: // Get verify setting → AL
      cpu.setReg8(EAX, emu._dosVerifyFlag ? 1 : 0);
      break;

    case 0x55: { // Create child PSP (DX=segment for new PSP)
      const newPspSeg = cpu.getReg16(EDX);
      const newPspLin = newPspSeg * 16;
      const srcPspLin = (emu._dosPSP || 0x100) * 16;
      // Copy 256 bytes from current PSP to new PSP
      for (let i = 0; i < 256; i++) {
        cpu.mem.writeU8(newPspLin + i, cpu.mem.readU8(srcPspLin + i));
      }
      // Update parent PSP pointer (offset 0x16) to point to current PSP
      cpu.mem.writeU16(newPspLin + 0x16, emu._dosPSP || 0x100);
      // Also store SI as the top-of-memory in the new PSP (offset 0x02)
      // runexe passes SI = exeldr_pspsi (top segment for the child)
      const pspSi = cpu.getReg16(ESI);
      if (pspSi > newPspSeg) {
        cpu.mem.writeU16(newPspLin + 0x02, pspSi);
      }
      // Save current drive/dir state so AH=4Ch can restore it after child exits
      emu._dosPspDriveState.set(newPspSeg, { drive: emu.currentDrive, dirs: new Map(emu.currentDirs) });
      // Mark PSP for IVT cleanup on exit (stale vectors in freed memory get reset to BIOS default)
      emu._dosPspSavedIVT.set(newPspSeg, { ivt: new Uint8Array(0), intVectors: new Map() });
      console.warn(`[AH=55] Create PSP at seg ${newPspSeg.toString(16)} (parent=${(emu._dosPSP||0x100).toString(16)}) SI=${pspSi.toString(16)}`);
      break;
    }

    case 0x56: // Rename file (DS:DX=old, ES:DI=new)
      dosRenameFile(cpu, emu);
      break;

    case 0x57: // Get/set file date and time (BX=handle)
      dosFileDateTime(cpu, emu);
      break;

    case 0x58: { // Get/set memory allocation strategy
      if (al === 0x00) {
        // Get: return first fit (0)
        cpu.setReg16(EAX, 0);
        cpu.setFlag(CF, false);
      } else if (al === 0x01) {
        // Set — accept silently
        cpu.setFlag(CF, false);
      } else if (al === 0x02) {
        // Get UMB link state — UMBs not linked (0)
        cpu.setReg16(EAX, 0);
        cpu.setFlag(CF, false);
      } else if (al === 0x03) {
        // Set UMB link state — accept silently
        cpu.setFlag(CF, false);
      } else {
        cpu.setFlag(CF, true);
        cpu.setReg16(EAX, 1);
      }
      break;
    }

    case 0x59: { // Get extended error information
      // AX=extended error code, BH=error class, BL=suggested action, CH=locus
      cpu.setReg16(EAX, 0); // no error
      cpu.reg[EBX] = (cpu.reg[EBX] & 0xFFFF0000) | 0x0000; // class=0, action=0
      cpu.setReg16(ECX, 0); // locus=0
      break;
    }

    case 0x5A: // Create temporary file (CX=attr, DS:DX=path prefix)
      dosCreateTempFile(cpu, emu);
      break;

    case 0x5B: // Create new file (fail if exists) CX=attr, DS:DX=filename
      dosCreateNewFile(cpu, emu);
      break;

    case 0x5C: // Lock/unlock file region
      dosLockFile(cpu, emu);
      break;

    case 0x67: // Set handle count
      dosSetHandleCount(cpu, emu);
      break;

    case 0x68: // Flush buffer (BX=handle)
      dosFlushBuffer(cpu, emu);
      break;

    case 0x6C: // Extended open/create (DOS 4.0+)
      dosExtendedOpen(cpu, emu);
      break;


    default:
      if (ah < 0x6D) console.warn(`[INT 21h] Unhandled AH=0x${ah.toString(16)} at EIP=0x${(cpu.eip >>> 0).toString(16)}`);
      // DOSBox behavior: for unknown functions, set AL=0 and don't set CF.
      // Functions >= 0x6D are simply skipped. This prevents DOS extenders
      // (like DOS4GW with AH=FFh) from seeing errors for their internal calls.
      cpu.setReg8(EAX, 0x00);
      break;
  }
  return true;
}

/**
 * Build DOS List of Lists (LoL) and MCB chain for INT 21h AH=52h.
 * MEM.EXE walks the MCB chain starting from LoL offset -2.
 */
function buildDosLoL(cpu: CPU, emu: Emulator): void {
  const mem = cpu.mem;

  // MCB chain was already set up by mz-loader.ts
  const MCB_FIRST_SEG = emu._dosMcbFirstSeg || 0x0060;

  // List of Lists structure
  // Allocate at a paragraph-aligned address above MCB chain
  // LoL has first MCB segment at offset -2 from the returned ES:BX
  // So we need: [word firstMCBseg] [LoL data...]
  const lolBase = ((emu.heapPtr + 0xF) & ~0xF);
  emu.heapPtr = lolBase + 128;
  // Zero it
  for (let i = 0; i < 128; i++) mem.writeU8(lolBase + i, 0);

  // Write first MCB segment at lolBase (this becomes offset -2 of LoL)
  mem.writeU16(lolBase, MCB_FIRST_SEG);

  // The returned pointer (ES:BX) points to lolBase+2
  // Key fields in LoL (offsets from ES:BX):
  // -2: first MCB segment (already written)
  // +0: pointer to first DPB (0 = none)
  // +4: pointer to first SFT (0 = none)
  // +22h: number of block devices
  // +24h: NUL device header
  const lolPtr = lolBase + 2;

  // DPB pointer = 0 (no drives)
  mem.writeU32(lolPtr + 0x00, 0xFFFFFFFF); // no DPB chain

  // SFT pointer
  mem.writeU32(lolPtr + 0x04, 0xFFFFFFFF);

  // Number of block devices at +0x20
  mem.writeU8(lolPtr + 0x20, 3); // C: D: E:

  // NUL device header at +0x22 (18 bytes)
  // Next pointer = FFFF:FFFF
  mem.writeU32(lolPtr + 0x22, 0xFFFFFFFF);
  // Attribute = 0x8004 (character device, NUL)
  mem.writeU16(lolPtr + 0x26, 0x8004);

  emu._dosLoLAddr = lolPtr;
}
