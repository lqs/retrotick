import type { Emulator } from '../emulator';

export interface FileRequest { save: boolean; filter?: string; initialDir?: string; defaultName?: string }

const DESKTOP = 'D:\\', OTHER_FILES = 'Z:\\';

/** Let the user choose a file, which the program finds afterwards; `chosen` gets its path, or null. False when nothing can be shown */
export function pickFile(emu: Emulator, { save, filter, initialDir, defaultName }: FileRequest, chosen: (path: string | null) => void): boolean {
  if (!emu.onShowCommonDialog) return false;
  if (save) {
    emu.onShowCommonDialog({
      type: 'file-save', filter, initialDir, defaultName,
      onResult: result => {
        const at = result?.path.toUpperCase();
        // Files of the desktop are written when the program closes them; others have to be there
        if (result && at?.startsWith(OTHER_FILES) && !emu.fs.externalFiles.has(at)) {
          emu.fs.externalFiles.set(at, { data: new Uint8Array(0), name: result.path.slice(OTHER_FILES.length) });
        }
        chosen(result?.path ?? null);
      },
    });
  } else {
    emu.onShowCommonDialog({
      type: 'file-open', filter, initialDir,
      onResult: result => {
        const at = result?.path.toUpperCase();
        if (result?.data && at?.startsWith(OTHER_FILES)) {
          emu.fs.externalFiles.set(at, { data: new Uint8Array(result.data), name: result.path.slice(OTHER_FILES.length) });
        } else if (result?.data && at?.startsWith(DESKTOP)) {
          emu.fs.virtualFileCache?.set(at.slice(DESKTOP.length).replace(/\\/g, '/'), result.data);
        }
        chosen(result?.path ?? null);
      },
    });
  }
  return true;
}
