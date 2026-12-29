import type { Memory } from './memory';

export interface LoadedMZ {
  loadSegment: number;     // real-mode segment where PSP is loaded
  pspLinear: number;       // linear address of PSP
  entryCS: number;         // real-mode CS value
  entryIP: number;         // IP value
  entrySS: number;         // real-mode SS value
  entrySP: number;         // SP value
  imageSize: number;       // total bytes of program image loaded
  mcbFirstSeg: number;     // first MCB segment for LoL
}

export interface MZEnvFlags { soundBlaster?: boolean; adlib?: boolean; gus?: boolean; }

/** Loadable part of an MZ file */
export interface MzImage {
  image: Uint8Array;
  relocations: { segment: number; offset: number }[];
  minAlloc: number;
  maxAlloc: number;
  cs: number; ip: number; ss: number; sp: number;
}

// Memory below the program:
//   0060: MCB of the environment, 0061: environment
//   just below the PSP: MCB of the program
const ENV_MCB_SEG = 0x0060;
const ENV_SEG = ENV_MCB_SEG + 1;
const DEFAULT_LOAD_SEG = 0x0100;
const TOP_SEG = 0xA000; // 640KB
const PARAGRAPH = 16;
const PSP_SIZE = 0x100;
const MCB_MIDDLE = 0x4D, MCB_LAST = 0x5A;
const MAX_COMMAND_TAIL = 126;
const JFT_SIZE = 20, STANDARD_HANDLES = 5, HANDLE_CLOSED = 0xFF;

/** First segment whose data cannot wrap below address 0, see isExePacked */
export const HIGH_LOAD_SEG = 0x1000;
const EXEPACK_MESSAGE = 'Packed file is corrupt';

/** The EXEPACK stub addresses memory below its own segment through offsets that wrap
 *  around 1 MB, so with the A20 line on it only unpacks when loaded above 64 KB. */
export function isExePacked(file: Uint8Array): boolean {
  const last = file.length - EXEPACK_MESSAGE.length;
  for (let at = file.indexOf(EXEPACK_MESSAGE.charCodeAt(0)); at >= 0 && at <= last; at = file.indexOf(EXEPACK_MESSAGE.charCodeAt(0), at + 1)) {
    let i = 1;
    while (i < EXEPACK_MESSAGE.length && file[at + i] === EXEPACK_MESSAGE.charCodeAt(i)) i++;
    if (i === EXEPACK_MESSAGE.length) return true;
  }
  return false;
}

const MZ_MAGIC = 0x5A4D;
const MZ_HEADER_SIZE = 0x1C, MZ_LFANEW = 0x3C, MZ_PAGE = 512;
const NEW_FORMATS = new Set([0x454C, 0x584C, 0x454E, 0x4550]); // LE, LX, NE, PE

/** Parse a DOS executable; null when the file has no MZ header */
export function parseMzImage(file: Uint8Array): MzImage | null {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const word = (at: number) => view.getUint16(at, true);
  if (file.length < MZ_HEADER_SIZE || word(0) !== MZ_MAGIC) return null;

  const lastPage = word(0x02), pages = word(0x04), headerSize = word(0x08) * PARAGRAPH;
  let end = pages === 0 ? file.length : (pages - 1) * MZ_PAGE + (lastPage || MZ_PAGE);
  // DOS extenders keep their protected-mode program behind the MZ image and expect
  // to find its header in memory
  if (file.length >= MZ_LFANEW + 4) {
    const newHeader = view.getUint32(MZ_LFANEW, true);
    if (newHeader >= headerSize && newHeader + 4 <= file.length && NEW_FORMATS.has(word(newHeader))) end = file.length;
  }

  const relocations: MzImage['relocations'] = [];
  const count = word(0x06), table = word(0x18);
  for (let at = table; at < table + count * 4 && at + 4 <= file.length; at += 4) {
    relocations.push({ offset: word(at), segment: word(at + 2) });
  }
  return {
    image: file.subarray(headerSize, Math.max(headerSize, Math.min(end, file.length))),
    relocations,
    minAlloc: word(0x0A), maxAlloc: word(0x0C),
    ss: word(0x0E), sp: word(0x10), ip: word(0x14), cs: word(0x16),
  };
}

/** Add `segment` to the segment references of an image loaded at `linear` */
export function relocateMzImage(memory: Memory, mz: MzImage, linear: number, segment: number): void {
  for (const reloc of mz.relocations) {
    const at = linear + reloc.segment * PARAGRAPH + reloc.offset;
    memory.writeU16(at, (memory.readU16(at) + segment) & 0xFFFF);
  }
}

function writeMcb(memory: Memory, seg: number, type: number, owner: number, paras: number): void {
  memory.writeU8(seg * PARAGRAPH, type);
  memory.writeU16(seg * PARAGRAPH + 1, owner);
  memory.writeU16(seg * PARAGRAPH + 3, paras);
}

const latin1 = (text: string) => Uint8Array.from(text, c => c.charCodeAt(0));

/** Lay out the environment, the PSP and the memory block chain of the first program */
function prepareProgram(memory: Memory, loadSeg: number, paras: number, exePath: string, commandLine: string, flags?: MZEnvFlags): void {
  writeMcb(memory, ENV_MCB_SEG, MCB_MIDDLE, loadSeg, loadSeg - 1 - ENV_SEG);
  const freeSeg = loadSeg + paras;
  writeMcb(memory, loadSeg - 1, freeSeg < TOP_SEG ? MCB_MIDDLE : MCB_LAST, loadSeg, paras);
  if (freeSeg < TOP_SEG) writeMcb(memory, freeSeg, MCB_LAST, 0, TOP_SEG - freeSeg - 1);

  const psp = loadSeg * PARAGRAPH;
  memory.copyFrom(psp, new Uint8Array([0xCD, 0x20])); // INT 20h
  memory.writeU16(psp + 0x02, TOP_SEG);
  memory.writeU16(psp + 0x16, loadSeg); // parent PSP
  // Job file table: stdin, stdout, stderr, aux and prn are open
  for (let i = 0; i < JFT_SIZE; i++) memory.writeU8(psp + 0x18 + i, i < STANDARD_HANDLES ? i : HANDLE_CLOSED);
  memory.writeU16(psp + 0x2C, ENV_SEG);
  memory.writeU16(psp + 0x32, JFT_SIZE);
  memory.writeU16(psp + 0x34, 0x0018); // far pointer to the table
  memory.writeU16(psp + 0x36, loadSeg);
  memory.copyFrom(psp + 0x50, new Uint8Array([0xCD, 0x21, 0xCB])); // INT 21h ; RETF

  const tail = latin1(commandLine ? ` ${commandLine}`.slice(0, MAX_COMMAND_TAIL) : '');
  memory.writeU8(psp + 0x80, tail.length);
  memory.copyFrom(psp + 0x81, tail);
  memory.writeU8(psp + 0x81 + tail.length, 0x0D);

  const variables = ['COMSPEC=C:\\COMMAND.COM', 'PATH=C:\\'];
  if (flags?.soundBlaster !== false) variables.push('BLASTER=A220 I7 D1 T4');
  if (flags?.gus !== false) variables.push('ULTRASND=240,1,1,5,5');
  memory.copyFrom(ENV_SEG * PARAGRAPH, latin1(`${variables.join('\0')}\0\0\x01\0${exePath}\0`));
}

export function loadMZ(arrayBuffer: ArrayBuffer, memory: Memory, exePath: string, envFlags?: MZEnvFlags, commandLine = ''): LoadedMZ {
  const file = new Uint8Array(arrayBuffer);
  const mz = parseMzImage(file);
  if (!mz) throw new Error('Not a DOS executable');
  const loadSegment = isExePacked(file) ? HIGH_LOAD_SEG : DEFAULT_LOAD_SEG;

  // DOS hands out as much as e_maxalloc asks for. Extender stubs rely on getting all
  // memory and shrink themselves before they start a child.
  const imageParas = (PSP_SIZE + mz.image.length + PARAGRAPH - 1) >>> 4;
  const available = TOP_SEG - loadSegment - 1; // one paragraph for the free block behind
  const paras = Math.max(imageParas + mz.minAlloc, Math.min(imageParas + mz.maxAlloc, available));
  prepareProgram(memory, loadSegment, paras, exePath, commandLine, envFlags);

  const imageSeg = loadSegment + PSP_SIZE / PARAGRAPH;
  memory.copyFrom(imageSeg * PARAGRAPH, mz.image);
  relocateMzImage(memory, mz, imageSeg * PARAGRAPH, imageSeg);
  return {
    loadSegment,
    pspLinear: loadSegment * PARAGRAPH,
    entryCS: (mz.cs + imageSeg) & 0xFFFF,
    entryIP: mz.ip,
    entrySS: (mz.ss + imageSeg) & 0xFFFF,
    entrySP: mz.sp,
    imageSize: mz.image.length,
    mcbFirstSeg: ENV_MCB_SEG,
  };
}

export function loadCOM(arrayBuffer: ArrayBuffer, memory: Memory, exePath: string, envFlags?: MZEnvFlags, commandLine = ''): LoadedMZ {
  const file = new Uint8Array(arrayBuffer);
  const loadSegment = DEFAULT_LOAD_SEG;
  const pspLinear = loadSegment * PARAGRAPH;
  prepareProgram(memory, loadSegment, (PSP_SIZE + file.length + PARAGRAPH - 1) >>> 4, exePath, commandLine, envFlags);
  memory.copyFrom(pspLinear + PSP_SIZE, file);
  return {
    loadSegment,
    pspLinear,
    entryCS: loadSegment,
    entryIP: PSP_SIZE,
    entrySS: loadSegment,
    entrySP: 0xFFFE,
    imageSize: file.length,
    mcbFirstSeg: ENV_MCB_SEG,
  };
}
