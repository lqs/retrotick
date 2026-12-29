import type { Emulator } from '../emulator';

const AVIERR_UNSUPPORTED = 0x80044065, AVIERR_FILEOPEN = 0x8004406F;

/** AVIFile: files cannot be opened with it, so its other functions have nothing to work on */
export function registerAvifil32(emu: Emulator): void {
  const avifil32 = emu.registerDll('AVIFIL32.DLL');
  const unsupported = () => AVIERR_UNSUPPORTED;

  avifil32.register('AVIFileInit', 0, () => 0);
  avifil32.register('AVIFileExit', 0, () => 0);
  const open = (): number => {
    if (emu.readArg(0)) emu.memory.writeU32(emu.readArg(0), 0);
    return AVIERR_FILEOPEN;
  };
  avifil32.register('AVIFileOpenA', 4, open);
  avifil32.register('AVIFileOpenW', 4, open);
  avifil32.register('AVIFileRelease', 1, () => 0);
  avifil32.register('AVIFileInfoA', 3, unsupported);
  avifil32.register('AVIFileGetStream', 4, unsupported);
  avifil32.register('AVIFileCreateStreamA', 3, unsupported);
  avifil32.register('AVIMakeCompressedStream', 4, unsupported);
  avifil32.register('AVISaveOptions', 5, () => 0); // cancelled
  avifil32.register('AVIStreamGetFrameOpen', 2, () => 0);
  avifil32.register('AVIStreamGetFrame', 2, () => 0);
  avifil32.register('AVIStreamGetFrameClose', 1, () => 0);
  avifil32.register('AVIStreamRelease', 1, () => 0);
  avifil32.register('AVIStreamSetFormat', 4, unsupported);
  avifil32.register('AVIStreamStart', 1, () => 0);
  avifil32.register('AVIStreamWrite', 8, unsupported);
}
