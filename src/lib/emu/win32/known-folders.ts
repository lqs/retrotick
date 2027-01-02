import type { Emulator } from '../emulator';
import { specialFolderPath } from './shell-namespace';
import { ERROR_FILE_NOT_FOUND } from './types';
import { S_OK } from './ole/constants';

const FACILITY_WIN32 = 0x80070000;

/** The CSIDL for the first part of a KNOWNFOLDERID, which tells them all apart */
const FOLDERS: Record<number, number> = {
  0xB4BFCC3A: 0x10, // Desktop
  0xFDD39AD0: 0x05, // Documents
  0x3EB685DB: 0x1A, // RoamingAppData
  0xF1B32785: 0x1C, // LocalAppData
  0x62AB5D82: 0x23, // ProgramData
  0xFD228CB7: 0x14, // Fonts
  0xF38BF404: 0x24, // Windows
  0x1AC14E77: 0x25, // System
  0xD65231B0: 0x25, // SystemX86
  0x905E63B6: 0x26, // ProgramFiles
  0x7C5A40EF: 0x26, // ProgramFilesX86
  0x33E28130: 0x27, // Pictures
  0x4BD8D571: 0x0D, // Music
  0x18989B1D: 0x0E, // Videos
  0x5E6C858F: 0x28, // Profile
};

export function registerKnownFolders(emu: Emulator): void {
  // SHGetKnownFolderPath(id, flags, token, address for the path, which the caller frees)
  emu.registerDll('SHELL32.DLL').register('SHGetKnownFolderPath', 4, () => {
    const result = emu.readArg(3), csidl = FOLDERS[emu.memory.readU32(emu.readArg(0))];
    const path = csidl === undefined ? undefined : specialFolderPath(csidl);
    const text = path === undefined ? 0 : emu.allocHeap((path.length + 1) * 2);
    if (path !== undefined) emu.memory.writeUTF16String(text, path.length > 3 ? path : path.replace(/\\$/, ''));
    emu.memory.writeU32(result, text);
    return path === undefined ? (FACILITY_WIN32 | ERROR_FILE_NOT_FOUND) >>> 0 : S_OK;
  });
}
