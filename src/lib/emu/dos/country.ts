import type { X86Cpu as CPU } from '../backend';
import { charToCp437, cp437ToChar } from '../cp437';
import type { Emulator } from '../emulator';
import { BIOS_BASE, BIOS_SEG } from './bios-rom';
import { toFarPointer } from './far-pointer';

const EAX = 0, ECX = 1, EDX = 2, EBX = 3, ESI = 6, EDI = 7;
const CF = 0x001;
const ERROR_FUNCTION = 1, ERROR_NOT_FOUND = 2;
const COUNTRY_USA = 1, CODE_PAGE_US = 437, CURRENT = 0xFFFF;
/** Empty lead byte table, in the DOS area between the interrupt stubs and the first memory block */
const DBCS_TABLE = 0x05F0;
const IN_DOS_FLAG = 0x05F4;
/** Where the tables are for DOS programs: a free part of the ROM */
const TABLES_OFF = 0xD000;
const UPPERCASE = 0x00, COLLATING = 0x90, TERMINATORS = 0x1A0, LEAD_BYTES = 0x1C0, CASE_MAP = 0x1D0, TABLES_SIZE = 0x1E0;
/** Information ids of INT 21h AH=65h and the table each of them gives */
const TABLE_OF_ID: Record<number, number> = { 0x02: UPPERCASE, 0x04: UPPERCASE, 0x05: TERMINATORS, 0x06: COLLATING, 0x07: LEAD_BYTES };
const COUNTRY_INFO_SIZE = 34, EXTENDED_INFO_SIZE = 41;
const FILE_NAME_TERMINATORS = '."/\\[]:|<>+=;,';

/** Upper case as DOS has it: letters without an upper case in the code page lose their accent */
function upperCase(byte: number): number {
  const char = cp437ToChar(byte);
  if (!/\p{Ll}/u.test(char)) return byte;
  const upper = char.toUpperCase(), plain = upper.normalize('NFD')[0];
  return upper.length > 1 ? byte : charToCp437(upper) ?? (plain < '\x80' ? charToCp437(plain)! : byte);
}

/** Sorts letters without regard to case and accents */
function sortWeight(byte: number): number {
  const base = cp437ToChar(byte).normalize('NFD')[0].toUpperCase();
  return /^[A-Z]$/.test(base) ? base.charCodeAt(0) : byte;
}

/** The tables, written when they are first needed */
function tables(emu: Emulator): number {
  if (emu._dosCountryTables) return emu._dosCountryTables;
  const at = emu._dosCountryTables = emu.isNE ? emu.allocHeap(TABLES_SIZE) : BIOS_BASE + TABLES_OFF, { memory } = emu;
  const write = (offset: number, bytes: number[]) => bytes.forEach((byte, i) => memory.writeU8(at + offset + i, byte));
  const table = (offset: number, bytes: number[]) => write(offset, [bytes.length & 0xFF, bytes.length >> 8, ...bytes]);
  table(UPPERCASE, Array.from({ length: 128 }, (_, i) => upperCase(0x80 + i)));
  table(COLLATING, Array.from({ length: 256 }, (_, i) => sortWeight(i)));
  // Lowest and highest character allowed, then the range that is not, then single ones that are not
  table(TERMINATORS, [1, 0x00, 0xFF, 0, 0x00, 0x20, 2, FILE_NAME_TERMINATORS.length, ...[...FILE_NAME_TERMINATORS].map(char => char.charCodeAt(0))]);
  write(LEAD_BYTES, [0, 0, 0, 0]);
  const map = TABLES_OFF + UPPERCASE + 2;
  write(CASE_MAP, [
    0x3C, 0x80,                         // CMP AL, 80h
    0x72, 0x09,                         // JB  done
    0x53,                               // PUSH BX
    0x2C, 0x80,                         // SUB AL, 80h
    0xBB, map & 0xFF, map >> 8,         // MOV BX, uppercase table
    0x2E, 0xD7,                         // CS: XLAT
    0x5B,                               // POP BX
    0xCB,                               // done: RETF
  ]);
  return at;
}

function writeCountryInfo(emu: Emulator, at: number): void {
  const { memory } = emu;
  for (let i = 0; i < COUNTRY_INFO_SIZE; i++) memory.writeU8(at + i, 0);
  const DATE_MDY = 0, TIME_12_HOURS = 0, SYMBOL_FIRST = 0;
  memory.writeU16(at, DATE_MDY);
  for (const [offset, char] of [[2, '$'], [7, ','], [9, '.'], [11, '-'], [13, ':'], [22, ',']] as const) memory.writeU8(at + offset, char.charCodeAt(0));
  memory.writeU8(at + 15, SYMBOL_FIRST);
  memory.writeU8(at + 16, 2); // digits after the decimal point
  memory.writeU8(at + 17, TIME_12_HOURS);
  if (emu.isNE) return;
  tables(emu);
  memory.writeU16(at + 18, TABLES_OFF + CASE_MAP);
  memory.writeU16(at + 20, BIOS_SEG);
}

const succeed = (cpu: CPU) => cpu.setFlag(CF, false);
function fail(cpu: CPU, error: number): void {
  cpu.setFlag(CF, true);
  cpu.setReg16(EAX, error);
}

/** INT 21h AH=38h: get or set the country */
export function countryInfo(cpu: CPU, emu: Emulator): void {
  const code = cpu.getReg16(EAX) & 0xFF, country = code === 0xFF ? cpu.getReg16(EBX) : code;
  succeed(cpu);
  if (cpu.getReg16(EDX) === CURRENT) return;
  if (country && country !== COUNTRY_USA) return fail(cpu, ERROR_NOT_FOUND);
  writeCountryInfo(emu, cpu.segBase(cpu.ds) + cpu.getReg16(EDX));
  cpu.setReg16(EBX, COUNTRY_USA);
  cpu.setReg16(EAX, COUNTRY_USA);
}

/** INT 21h AH=65h: tables of the country, and changing characters to upper case */
export function extendedCountryInfo(cpu: CPU, emu: Emulator): void {
  const { memory } = emu, id = cpu.getReg16(EAX) & 0xFF, text = cpu.segBase(cpu.ds) + cpu.getReg16(EDX);
  const upper = (byte: number) => (byte < 0x80 ? String.fromCharCode(byte).toUpperCase().charCodeAt(0) : memory.readU8(tables(emu) + UPPERCASE + 2 + byte - 0x80));
  succeed(cpu);
  switch (id) {
    case 0x20: case 0xA0: // the character in DL
      cpu.setReg8(EDX, upper(cpu.getReg8(EDX)));
      return;
    case 0x21: case 0xA1: // CX characters
      for (let i = 0; i < cpu.getReg16(ECX); i++) memory.writeU8(text + i, upper(memory.readU8(text + i)));
      return;
    case 0x22: case 0xA2: // up to a NUL
      for (let at = text, byte; (byte = memory.readU8(at)); at++) memory.writeU8(at, upper(byte));
      return;
    case 0x23: // whether DL means yes (1), no (0) or neither (2)
      cpu.setReg16(EAX, { Y: 1, N: 0 }[String.fromCharCode(upper(cpu.getReg8(EDX)))] ?? 2);
      return;
  }
  const codePage = cpu.getReg16(EBX), country = cpu.getReg16(EDX), room = cpu.getReg16(ECX), to = cpu.segBase(cpu.es) + cpu.getReg16(EDI);
  if (id !== 0x01 && !(id in TABLE_OF_ID) || room < 5) return fail(cpu, ERROR_FUNCTION);
  if (![CURRENT, CODE_PAGE_US].includes(codePage) || ![CURRENT, COUNTRY_USA].includes(country)) return fail(cpu, ERROR_NOT_FOUND);
  let size = 5;
  if (id === 0x01) {
    size = Math.min(room, EXTENDED_INFO_SIZE);
    const before = Array.from({ length: EXTENDED_INFO_SIZE }, (_, i) => memory.readU8(to + i));
    writeCountryInfo(emu, to + 7);
    memory.writeU16(to + 1, size - 3);
    memory.writeU16(to + 3, COUNTRY_USA);
    memory.writeU16(to + 5, CODE_PAGE_US);
    for (let i = size; i < EXTENDED_INFO_SIZE; i++) memory.writeU8(to + i, before[i]);
  } else {
    const table = toFarPointer(emu, tables(emu) + TABLE_OF_ID[id]);
    memory.writeU16(to + 1, table.offset);
    memory.writeU16(to + 3, table.segment);
  }
  memory.writeU8(to, id);
  cpu.setReg16(ECX, size);
}

/** INT 21h AH=63h: DS:SI → the lead bytes of double-byte characters, of which there are none */
export function leadByteTable(cpu: CPU, emu: Emulator): void {
  const at = emu.isNE ? tables(emu) + LEAD_BYTES : DBCS_TABLE;
  emu.memory.writeU16(at, 0);
  const table = toFarPointer(emu, at);
  cpu.ds = table.segment;
  cpu.setReg16(ESI, table.offset);
  succeed(cpu);
}

/** INT 21h AH=34h: ES:BX → the flag that tells whether DOS is busy */
export function inDosFlag(cpu: CPU, emu: Emulator): void {
  const flag = toFarPointer(emu, emu.isNE ? tables(emu) + LEAD_BYTES + 2 : IN_DOS_FLAG);
  cpu.es = flag.segment;
  cpu.setReg16(EBX, flag.offset);
}
