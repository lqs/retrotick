import type { Emulator } from '../../emulator';
import { directDrawOf } from '../ddraw';
import {
  CDS_TEST, DISP_CHANGE_BADMODE, DISP_CHANGE_SUCCESSFUL, DM_BITSPERPEL, DM_DISPLAYFREQUENCY, DM_PELSHEIGHT, DM_PELSWIDTH,
  ENUM_CURRENT_SETTINGS, ENUM_REGISTRY_SETTINGS, WM_DISPLAYCHANGE,
} from '../types';
import type { WindowInfo } from './types';
import { clientSize } from './_helpers';

/** Offsets in DEVMODE of dmSize and dmFields; the names before them are twice as long in DEVMODEW */
const ANSI = { size: 156, dmSize: 36, dmFields: 40, dmBitsPerPel: 104 };
const WIDE = { size: 220, dmSize: 68, dmFields: 72, dmBitsPerPel: 168 };
const REFRESH_RATE = 60;

const COMMON_SIZES = [
  [640, 480], [800, 600], [1024, 768], [1152, 864], [1280, 720], [1280, 800], [1280, 960], [1280, 1024],
  [1366, 768], [1440, 900], [1600, 900], [1600, 1200], [1680, 1050], [1920, 1080], [1920, 1200],
];
const DEPTHS = [16, 32];

interface Mode { width: number; height: number; bpp: number }

export function registerDisplaySettings(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');
  const { memory } = emu;
  const display = () => directDrawOf(emu).ctx.display;
  const current = (): Mode => ({ width: emu.screenWidth, height: emu.screenHeight, bpp: emu.screenBpp });

  function modeAt(index: number): Mode | undefined {
    const { desktop } = display();
    if (index === ENUM_CURRENT_SETTINGS) return current();
    if (index === ENUM_REGISTRY_SETTINGS) return desktop;
    const modes = COMMON_SIZES.filter(([width, height]) => width <= desktop.width && height <= desktop.height)
      .flatMap(([width, height]) => DEPTHS.map(bpp => ({ width, height, bpp })));
    if (!modes.some(mode => mode.width === desktop.width && mode.height === desktop.height)) modes.push(desktop);
    return modes[index];
  }

  for (const [suffix, layout] of [['A', ANSI], ['W', WIDE]] as const) {
    const fieldsOf = (address: number) => ({ bpp: address + layout.dmBitsPerPel, width: address + layout.dmBitsPerPel + 4, height: address + layout.dmBitsPerPel + 8, frequency: address + layout.dmBitsPerPel + 16 });

    const enumerate = (): number => {
      const mode = modeAt(emu.readArg(1) | 0), address = emu.readArg(2);
      if (!mode || !address) return 0;
      // Older programs pass a shorter structure, but always one that holds the mode
      const at = fieldsOf(address);
      for (let i = 0; i < at.frequency + 4 - address; i += 4) memory.writeU32(address + i, 0);
      memory.writeU16(address + layout.dmSize, layout.size);
      memory.writeU32(address + layout.dmFields, DM_BITSPERPEL | DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY);
      memory.writeU32(at.bpp, mode.bpp);
      memory.writeU32(at.width, mode.width);
      memory.writeU32(at.height, mode.height);
      memory.writeU32(at.frequency, REFRESH_RATE);
      return 1;
    };
    user32.register(`EnumDisplaySettings${suffix}`, 3, enumerate);
    user32.register(`EnumDisplaySettingsEx${suffix}`, 4, enumerate);

    const change = (address: number, flags: number): number => {
      const before = current();
      let mode: Mode | null = null;
      if (address) {
        const at = fieldsOf(address), given = memory.readU32(address + layout.dmFields);
        const read = (field: number, where: number, otherwise: number): number => (given & field ? memory.readU32(where) : otherwise);
        if (given & (DM_BITSPERPEL | DM_PELSWIDTH | DM_PELSHEIGHT)) {
          mode = { width: read(DM_PELSWIDTH, at.width, before.width), height: read(DM_PELSHEIGHT, at.height, before.height), bpp: read(DM_BITSPERPEL, at.bpp, before.bpp) };
          const { width, height, bpp } = mode, { desktop } = display();
          const known = COMMON_SIZES.some(size => size[0] === width && size[1] === height) || (desktop.width === width && desktop.height === height);
          if (!known || ![8, ...DEPTHS].includes(bpp)) return DISP_CHANGE_BADMODE;
        }
      }
      if (flags & CDS_TEST) return DISP_CHANGE_SUCCESSFUL;
      if (mode) display().setMode(mode.width, mode.height, mode.bpp);
      else display().restoreMode();
      const after = current(), wnd = emu.handles.get<WindowInfo>(emu.mainWindow);
      if (wnd && (after.width !== before.width || after.height !== before.height || after.bpp !== before.bpp)) {
        if (wnd.wndProc) emu.postMessage(wnd.hwnd, WM_DISPLAYCHANGE, after.bpp, (after.height & 0xFFFF) << 16 | after.width & 0xFFFF);
        const { cw, ch } = clientSize(wnd);
        emu.setupCanvasSize(cw, ch);
        emu.onWindowChange?.(wnd);
      }
      return DISP_CHANGE_SUCCESSFUL;
    };
    user32.register(`ChangeDisplaySettings${suffix}`, 2, () => change(emu.readArg(0), emu.readArg(1)));
    user32.register(`ChangeDisplaySettingsEx${suffix}`, 5, () => change(emu.readArg(1), emu.readArg(3)));
  }
}
