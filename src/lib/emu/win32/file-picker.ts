import type { FileChoice, FileDialogOptions } from '../common-dialogs';
import type { Emulator } from '../emulator';

export interface FileRequest extends FileDialogOptions { save: boolean }

const DESKTOP = 'D:\\', OTHER_FILES = 'Z:\\';

/** Let the user choose a file, which the program finds afterwards; `chosen` gets its path, or null. False when nothing can be shown */
export function pickFile(emu: Emulator, { save, ...options }: FileRequest, chosen: (path: string | null, choice: FileChoice | null) => void): boolean {
  if (!emu.onShowCommonDialog) return false;
  const keep = ({ path, data }: { path: string; data?: ArrayBuffer }) => {
    const at = path.toUpperCase();
    if (save) {
      // Files of the desktop are written when the program closes them; others have to be there
      if (at.startsWith(OTHER_FILES) && !emu.fs.externalFiles.has(at)) emu.fs.externalFiles.set(at, { data: new Uint8Array(0), name: path.slice(OTHER_FILES.length) });
    } else if (data && at.startsWith(OTHER_FILES)) emu.fs.externalFiles.set(at, { data: new Uint8Array(data), name: path.slice(OTHER_FILES.length) });
    else if (data && at.startsWith(DESKTOP)) emu.fs.virtualFileCache?.set(at.slice(DESKTOP.length).replace(/\\/g, '/'), data);
  };
  emu.onShowCommonDialog({
    type: save ? 'file-save' : 'file-open', ...options,
    onResult: (choice: FileChoice | null) => {
      if (choice) [choice, ...choice.others ?? []].forEach(keep);
      chosen(choice?.path ?? null, choice);
    },
  });
  return true;
}
