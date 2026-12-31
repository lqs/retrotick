import type { Emulator } from '../../emulator';
import { isDosValidDrive } from '../../dos/path';

const DDL_DIRECTORY = 0x0010, DDL_DRIVES = 0x4000, DDL_EXCLUSIVE = 0x8000;
const DRIVES = 26, LETTER_A = 0x61;

/** What LB_DIR and DlgDirList put into a list: files, [folders] and [-drives-] */
export function directoryListing(emu: Emulator, spec: string, attributes: number): string[] {
  const entries = emu.shortListing(emu.resolvePath(spec));
  const files = attributes & DDL_EXCLUSIVE ? [] : entries.filter(({ isDir }) => !isDir).map(({ name }) => name.toLowerCase());
  const folders = attributes & DDL_DIRECTORY ? entries.filter(({ isDir, name }) => isDir && name !== '.').map(({ name }) => `[${name.toLowerCase()}]`) : [];
  const drives = attributes & DDL_DRIVES ? Array.from({ length: DRIVES }, (_, i) => i).filter(isDosValidDrive).map(i => `[-${String.fromCharCode(LETTER_A + i)}-]`) : [];
  return [...files, ...folders, ...drives];
}
