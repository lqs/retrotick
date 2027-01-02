import { workArea } from './monitors';
import type { Emulator } from '../../emulator';

const SPI_GETICONTITLELOGFONT = 0x1F;
const SPI_GETNONCLIENTMETRICS = 0x29;
const SPI_GETWORKAREA = 0x30;
const SPI_GETWHEELSCROLLLINES = 0x68;

const LF_WEIGHT = 16, LF_FACE_NAME = 28, LF_FACESIZE = 32;
const FW_NORMAL = 400, FW_BOLD = 700;
const FONT_HEIGHT = -11;
const FACE_NAME = 'Tahoma';

const BORDER = 1, SCROLL_BAR = 16, CAPTION = 18, SMALL_CAPTION = 15, MENU = 18;
const WHEEL_LINES = 3;

export function registerSystemParameters(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  const systemParametersInfo = (wide: boolean): number => {
    const mem = emu.memory;
    const action = emu.readArg(0);
    let at = emu.readArg(2);
    if (!at) return 0;
    const put = (...values: number[]) => { for (const value of values) { mem.writeU32(at, value >>> 0); at += 4; } };
    const putFont = (weight: number) => {
      const size = LF_FACE_NAME + LF_FACESIZE * (wide ? 2 : 1);
      for (let i = 0; i < size; i += 4) mem.writeU32(at + i, 0);
      mem.writeU32(at, FONT_HEIGHT >>> 0);
      mem.writeU32(at + LF_WEIGHT, weight);
      if (wide) mem.writeUTF16String(at + LF_FACE_NAME, FACE_NAME); else mem.writeCString(at + LF_FACE_NAME, FACE_NAME);
      at += size;
    };
    switch (action) {
      case SPI_GETWORKAREA:
        put(...workArea(emu));
        return 1;
      case SPI_GETWHEELSCROLLLINES:
        put(WHEEL_LINES);
        return 1;
      case SPI_GETICONTITLELOGFONT:
        putFont(FW_NORMAL);
        return 1;
      case SPI_GETNONCLIENTMETRICS:
        at += 4; // cbSize
        put(BORDER, SCROLL_BAR, SCROLL_BAR, CAPTION, CAPTION);
        putFont(FW_BOLD);
        put(SMALL_CAPTION, SMALL_CAPTION);
        putFont(FW_NORMAL);
        put(MENU, MENU);
        for (let font = 0; font < 3; font++) putFont(FW_NORMAL); // menu, status bar, message box
        return 1;
      default:
        return 0;
    }
  };
  user32.register('SystemParametersInfoA', 4, () => systemParametersInfo(false));
  user32.register('SystemParametersInfoW', 4, () => systemParametersInfo(true));
}
