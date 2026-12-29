import type { Emulator } from '../../emulator';
import { ComClass } from '../com-class';
import type { ComMethods } from '../com-object';
import { PRIMARY_MONITOR } from '../types';
import { E_NOINTERFACE } from '../ddraw/constants';
import { writeCaps } from './caps';
import { createDevice } from './device';
import {
  D3DDEVTYPE_HAL, D3DERR_INVALIDCALL, D3DERR_NOTAVAILABLE, D3DFMT, D3DRTYPE, D3DUSAGE_DEPTHSTENCIL, D3DUSAGE_QUERY_FILTER,
  D3DUSAGE_QUERY_SRGBREAD, D3DUSAGE_QUERY_SRGBWRITE, D3DUSAGE_QUERY_VERTEXTEXTURE, D3DUSAGE_RENDERTARGET, D3D_OK, SIZEOF_D3DADAPTER_IDENTIFIER9,
} from './constants';

/** Stack arguments of the IDirect3D9 methods */
const DIRECT3D9_ARGS = [3, 1, 1, 2, 1, 4, 3, 5, 3, 6, 7, 7, 6, 5, 4, 2, 7];

const MODES = [[640, 480], [800, 600], [1024, 768], [1280, 720], [1280, 960], [1280, 1024]];
const REFRESH_RATE = 60;
const VENDOR_MICROSOFT = 0x1414;
const DRIVER = 'retrotick.dll', DESCRIPTION = 'RetroTick Direct3D 9', DEVICE_NAME = '\\\\.\\DISPLAY1';

const F = D3DFMT;
const DISPLAY_FORMATS: number[] = [F.X8R8G8B8, F.R5G6B5];
const TARGET_FORMATS: number[] = [F.A8R8G8B8, F.X8R8G8B8, F.R5G6B5];
const DEPTH_FORMATS: number[] = [F.D24S8, F.D24X8, F.D16];
const COLOR_TEXTURES: number[] = [F.A8R8G8B8, F.X8R8G8B8, F.R5G6B5, F.X1R5G5B5, F.A1R5G5B5, F.A4R4G4B4, F.A8, F.A8B8G8R8, F.X8B8G8R8, F.L8, F.A8L8, F.DXT1, F.DXT3, F.DXT5];
const BUMP_TEXTURES: number[] = [F.V8U8, F.Q8W8V8U8];
const SRGB_TEXTURES: number[] = [F.A8R8G8B8, F.X8R8G8B8, F.DXT1, F.DXT3, F.DXT5];

/** Whether a resource can be made in a format */
function isSupported(usage: number, type: number, format: number): boolean {
  if (usage & D3DUSAGE_DEPTHSTENCIL) return DEPTH_FORMATS.includes(format);
  if (usage & D3DUSAGE_QUERY_VERTEXTEXTURE) return false;
  if (type === D3DRTYPE.indexBuffer) return format === F.INDEX16 || format === F.INDEX32;
  if (type === D3DRTYPE.vertexBuffer) return true;
  if (usage & D3DUSAGE_RENDERTARGET || type === D3DRTYPE.surface) return TARGET_FORMATS.includes(format);
  if (usage & D3DUSAGE_QUERY_SRGBWRITE) return false;
  if (usage & D3DUSAGE_QUERY_SRGBREAD) return SRGB_TEXTURES.includes(format);
  if (usage & D3DUSAGE_QUERY_FILTER && !COLOR_TEXTURES.includes(format)) return BUMP_TEXTURES.includes(format);
  return COLOR_TEXTURES.includes(format) || BUMP_TEXTURES.includes(format);
}

interface Direct3D9 { references: number }

const direct3dMethods = (emu: Emulator) => (get: () => Direct3D9): ComMethods => {
  const { memory } = emu;
  const answer = (supported: boolean): number => (supported ? D3D_OK : D3DERR_NOTAVAILABLE);
  const isHal = (index: number): boolean => emu.readArg(1) === 0 && emu.readArg(index) === D3DDEVTYPE_HAL;
  const writeMode = (address: number, [width, height]: number[], format: number): number => {
    [width, height, REFRESH_RATE, format].forEach((value, i) => memory.writeU32(address + i * 4, value));
    return D3D_OK;
  };
  return {
    0: () => E_NOINTERFACE,
    1: () => ++get().references,
    2: () => (get().references = Math.max(0, get().references - 1)),
    3: () => D3DERR_NOTAVAILABLE, // RegisterSoftwareDevice
    4: () => 1, // GetAdapterCount
    5: () => { // GetAdapterIdentifier(this, adapter, flags, identifier)
      const address = emu.readArg(3);
      if (emu.readArg(1) || !address) return D3DERR_INVALIDCALL;
      memory.fill(address, SIZEOF_D3DADAPTER_IDENTIFIER9, 0);
      memory.writeCString(address, DRIVER);
      memory.writeCString(address + 512, DESCRIPTION);
      memory.writeCString(address + 1024, DEVICE_NAME);
      memory.writeU32(address + 1064, VENDOR_MICROSOFT);
      return D3D_OK;
    },
    6: () => (emu.readArg(1) === 0 && DISPLAY_FORMATS.includes(emu.readArg(2)) ? MODES.length : 0), // GetAdapterModeCount
    7: () => { // EnumAdapterModes(this, adapter, format, index, mode)
      const [adapter, format, index, address] = [1, 2, 3, 4].map(i => emu.readArg(i));
      if (adapter || !address || !MODES[index] || !DISPLAY_FORMATS.includes(format)) return D3DERR_INVALIDCALL;
      return writeMode(address, MODES[index], format);
    },
    8: () => { // GetAdapterDisplayMode(this, adapter, mode)
      if (emu.readArg(1) || !emu.readArg(2)) return D3DERR_INVALIDCALL;
      return writeMode(emu.readArg(2), [emu.screenWidth, emu.screenHeight], F.X8R8G8B8);
    },
    9: () => { // CheckDeviceType(this, adapter, type, display format, back buffer format, windowed)
      const backBuffer = emu.readArg(4);
      return answer(isHal(2) && DISPLAY_FORMATS.includes(emu.readArg(3)) && (TARGET_FORMATS.includes(backBuffer) || (backBuffer === F.UNKNOWN && emu.readArg(5) !== 0)));
    },
    10: () => answer(isHal(2) && isSupported(emu.readArg(4), emu.readArg(5), emu.readArg(6))), // CheckDeviceFormat(…, display format, usage, type, format)
    11: () => { // CheckDeviceMultiSampleType(this, adapter, type, format, windowed, samples, quality levels)
      if (emu.readArg(6)) memory.writeU32(emu.readArg(6), 1);
      return answer(isHal(2) && emu.readArg(5) === 0);
    },
    12: () => answer(isHal(2) && TARGET_FORMATS.includes(emu.readArg(4)) && DEPTH_FORMATS.includes(emu.readArg(5))), // CheckDepthStencilMatch
    13: () => answer(isHal(2) && TARGET_FORMATS.includes(emu.readArg(3)) && TARGET_FORMATS.includes(emu.readArg(4))), // CheckDeviceFormatConversion
    14: () => { // GetDeviceCaps(this, adapter, type, caps)
      if (emu.readArg(1) || !emu.readArg(3)) return D3DERR_INVALIDCALL;
      if (!isHal(2)) return D3DERR_NOTAVAILABLE;
      writeCaps(memory, emu.readArg(3));
      return D3D_OK;
    },
    15: () => (emu.readArg(1) === 0 ? PRIMARY_MONITOR : 0), // GetAdapterMonitor
    16: () => { // CreateDevice(this, adapter, type, window, behavior, parameters, device)
      const [adapter, type, window, behavior, parameters, out] = [1, 2, 3, 4, 5, 6].map(i => emu.readArg(i));
      if (!parameters || !out) return D3DERR_INVALIDCALL;
      memory.writeU32(out, 0);
      if (adapter || type !== D3DDEVTYPE_HAL) return D3DERR_NOTAVAILABLE;
      const device = createDevice(emu, { direct3d: emu.readArg(0), window, behavior }, parameters);
      if (!device) return D3DERR_NOTAVAILABLE;
      get().references++;
      memory.writeU32(out, device);
      return D3D_OK;
    },
  };
};

/** Direct3D 9, drawn by the graphics chip through WebGL2 */
export function registerD3d9(emu: Emulator): void {
  const d3d9 = emu.registerDll('D3D9.DLL');
  let objects: ComClass<Direct3D9> | undefined;

  d3d9.register('Direct3DCreate9', 1, () => {
    objects ??= new ComClass(emu, 'IDirect3D9', DIRECT3D9_ARGS, direct3dMethods(emu));
    return objects.create({ references: 1 });
  });
  d3d9.register('D3DPERF_SetOptions', 1, () => 0);
  d3d9.register('D3DPERF_GetStatus', 0, () => 0);
  d3d9.register('D3DPERF_BeginEvent', 2, () => 0);
  d3d9.register('D3DPERF_EndEvent', 0, () => 0);
}
